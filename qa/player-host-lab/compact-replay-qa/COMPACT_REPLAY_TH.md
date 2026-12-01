# D16 WSS-first: อ่านฐานเฉพาะเมื่อเริ่ม/กู้ห้อง และส่งเฉพาะเหตุการณ์ใหม่

พัฒนาต้นแบบ QA แยกจากเส้นทางเกมจริง ใช้กติกา `backend/railway/rules.js` เดิม (blob `e5436edac8fe597b726a166e7fcd08df09a73bd8`), WebSocket จริงบน loopback และ PostgreSQL 17.12 ชั่วคราว. ไม่เปลี่ยน UI v12, main, railway deploy หรือ Supabase. ใช้จ่ายเพิ่ม $0.

## ทดสอบ A/B แบบเล่นครบเกม

ชุดควบคุมอ้างอิงเขียน/อ่านสถานะเต็มและส่ง JSON ทุกตา ไม่ใช่การวัดเทียบ Production. รุ่นใหม่ใช้สถานะใน RAM, เขียนเหตุการณ์ซึ่งเซิร์ฟเวอร์เป็นผู้ตัดสิน **11 B** และส่ง delta **15 B** (รวม revision) ให้ผู้เล่นหลัง commit. บันทึก checkpoint ทุก 16 ตา และตัด log ที่ checkpoint ครอบคลุมใน transaction เดียว; ตอนจบ commit คะแนนกับสถานะจบก่อนส่ง. เว็บจริงยังไม่ได้ใช้เฟรมนี้; ยังไม่รวม TLS, Auth, signed receipt หรือความแตกต่างระหว่างหลาย replicas.

| วัดต่อเกม 55 ตา | ควบคุม snapshot | compact |
|---|---:|---:|
| SELECT สถานะระหว่างเล่น | 55 | **0** |
| PostgreSQL → game (protocol รวม ACK) | 160,907 B | **1,435 B (−99.11%)** |
| game → PostgreSQL | 158,725 B | **17,849 B (−88.75%)** |
| WebSocket payload ถึงผู้เล่น (รวม snapshot เริ่มเกม) | 604,100 B | **5,552 B (−99.08%)** |
| ส่ง intent จน 4 ที่นั่งประมวลผลครบ p95 | 13.44 ms | 4.29 ms |

ตรงกัน **220/220 สถานะ** ของผู้เล่นทุกที่นั่งตลอดเกม มีข้ามตา, Lucky Box หนึ่งครั้ง, ผู้ชนะ +10 และ ledger ตรง. ลองส่ง settlement revision เดิมซ้ำแล้วถูกปฏิเสธและคะแนนไม่เพิ่ม. ตัด process ด้วย SIGKILL หลัง commit revision 19 แต่ก่อนส่งให้ผู้เล่น (ทุกที่นั่งยังอยู่ revision 18); process ใหม่อ่าน checkpoint 16 และเล่นเหตุการณ์ 3 รายการซ้ำจนได้ revision 19 ตรงกับรอบควบคุม, กลับครบ 4/4, เล่นจบและคะแนนตรง. กู้หนึ่งครั้งอ่าน **2,553 B** จากฐาน ไม่รวม startup/TLS. การกู้เป็น reconnect สังเคราะห์ ไม่ใช่การพิสูจน์ session auth หรือการแย่ง lease หลายเครื่อง.

ค่า CPU/RSS ดิบมาจาก process เดียวในชุดสั้น ไม่มีระดับโหลด/ระยะเวลาเท่ากัน จึง **ไม่สรุป % ประหยัด CPU/RAM** หรือยืนยัน p95 จริงบนอินเทอร์เน็ต. ไฟล์ [ผลดิบ](results.json) แยก steady, checkpoint, settlement และ restart.

## งบ: ลด SELECT ได้ แต่ยังไม่พอผ่าน Supabase Free

- แม้ไม่มี SELECT ระหว่างเล่น แต่ ACK ยัง **26 B/ตา** หลังเตรียม statement. ที่ workload Free4 669.6 ล้านตาต่อ 31 วัน เป็น **17.41 GB** จาก ACK อย่างเดียว; ถ้า VIP2 ครึ่งหนึ่งเป็น **26.11 GB**. ยังไม่รวม Auth, reconnect, rank, pool/TLS. ต้องรวมการยืนยันข้ามห้องและวัดค่าเฉลี่ยของขนาดชุดจริง แทนที่จะคูณอัตราลดจากชุดควบคุมเป็นบิล.
- Checkpoint JSON ในรอบนี้เฉลี่ย **3,125 B ต่อครั้ง**; ความถี่ทุก 16 ตาเป็นต้นทุนขาขึ้นมากกว่า action เอง. รอบถัดไปให้ลองเก็บ checkpoint ขนาดกะทัดรัดแบบกำหนดรุ่น สร้าง history จาก log ที่จำกัดและคง retention สำหรับกู้คืน; รวมงานเขียนข้ามห้อง, emit หลัง durable ACK, ตรวจ gap/lease/generation และไม่ทอยซ้ำเมื่อผล commit ไม่ทราบ. คงแยก Auth/score/rank/reconnect และวัด TLS/cost ภายหลังเมื่อได้รับอนุมัติ.
- ทางเลือกฐานข้อมูล (ไม่มีการสมัคร/ย้าย): **Supabase Free** เป็นตัวหลัก ใช้โควตาขาลง uncached 5 GB ร่วมทั้งองค์กร [เอกสาร](https://supabase.com/docs/guides/platform/manage-your-usage/egress). **Neon Free** เป็น PostgreSQL ที่เหมาะกับ QA ไม่ใช่คำตอบตรง ๆ สำหรับ DB ที่ต้องทำงานทั้งเดือน: 100 CU-hours ต่อโปรเจกต์, ที่ขั้นต่ำ 0.25 CU ใช้ได้ 400 ชั่วโมง เทียบกับ 744 ชั่วโมงของเดือน 31 วัน; การย้ายต้องทดสอบ identity/permissions และต้นทุนใหม่ [ราคา](https://neon.com/pricing) · [รายละเอียด Free](https://neon.com/blog/neon-free-plan-1-gb-per-project). **Railway PostgreSQL แบบ private** เป็นตัวเปรียบเทียบถ้าไม่พอโควตา: ลด public egress ระหว่างแอปกับฐานแต่เพิ่ม compute, storage, backup และงานปฏิบัติการ; volume มีข้อจำกัด replica และ downtime ตอน deploy. ไม่อนุมัติให้ provision หรือแทน Supabase; ต้องเทียบต้นทุนรวมและกู้ข้ามเครื่องก่อน [Private networking](https://docs.railway.com/pricing/cost-control#use-private-networking) · [Volume limits](https://docs.railway.com/volumes/reference). ยังไม่มีตัวเลือกไหนพิสูจน์ **10K × 24/7 × 31 วัน ≤ ฿1,000 รวมทุกค่าใช้จ่าย**.

**รันซ้ำ:** Node 24, PostgreSQL 17, pg/ws จาก lockfile ของ runtime และ `LUCKY_RULES_PATH` เป็น absolute path ของ rules.js ที่ปักใน repo; ตั้ง `PGBIN` แล้ว `bash run.sh`. ตั้ง `LUCKY_PG_MODULE`/`LUCKY_WS_MODULE` เป็น absolute path หากโมดูลอยู่ใน runtime ที่ประกอบแยก. สคริปต์ใช้ DB/WS เฉพาะ 127.0.0.1 และล้าง DB test อัตโนมัติ. ไม่ใช้ข้อมูลจริง.

**P0–P6 โค้ด/ทดสอบ/พร้อมจริง:** P0 100/100/N/A, P1 90/95/80, P2 90/98/65, P3 88/98/46, P4 76/95/77, P5 99/99/30, P6 0/0/0. รวม 79.20/87.35/55.37%; คงเดิมเพราะยังเป็นต้นแบบเฉพาะเครื่อง.
