# แก้ Free4 แมตช์ถัดไป: Native PostgreSQL 17.12 + WebSocket สอง process

นำ [ผล Hosted Singapore 100/25](../p5-hosted-100-readiness/HOSTED_PASS_TH.md) มาใช้ต่อโดยไม่ทดสอบรอบเดิมซ้ำ. Runner เดิมจบหลังทอย 4 ตา จึงไม่เคยเดินผ่านจุดจบเกมและจับคู่ซ้ำ.

- **พบข้อผิดพลาดจริง:** ฝั่งเจ้าของห้องยังผูก socket/session กับห้องที่จบแล้ว. ทดสอบควบคุมด้วย bundle `c9362944f6836e523a3a141b0e731ced5ca07e50` โดยไม่ลง patch: เกมจบและผู้เล่นกลับเข้าห้องข้าม listener ได้ก่อนชนะ แต่คำสั่ง join ห้องถัดไปบน socket เดิมถูกปฏิเสธว่า “อยู่ในคิวหรือห้องแล้ว”.
- **แก้เฉพาะ shared Free4:** หลัง DB commit สำเร็จและส่งผลตาสุดท้ายแล้ว ล้างเฉพาะห้อง/session/timer/relay binding ที่ยังตรงกับห้องเก่า โดยไม่ปิด WebSocket; ไม่เปลี่ยนทาง VIP หรือ UI v12. Observer ฝั่งอื่นใช้กลไก stop ตอนเห็นสถานะ finished ตามเดิม. [Patch](rematch-native/terminal-rematch.patch) ยังไม่รวมเข้าฐาน deploy.
- **Native ผ่าน 1/1:** 4 ผู้เล่นบน 2 listener, ผ่าน 2 แมตช์ (แมตช์แรกจบจาก fixture ใกล้เส้นชัย; แมตช์ที่สองเปิดและเล่นต่อ); resume ข้าม listener ใช้ UID/seat/revision/board/deadline เดิม. ทุก seat เริ่มเกมใหม่บน socket ที่ถืออยู่โดยไม่ปิดสายเพิ่ม, revision กลับเป็น 0 และคะแนนเกมใหม่เริ่มที่ 0. ห้องเก่าไม่ถูกเปิดซ้ำ, 3 receipts ถูกแยกห้อง, บันทึก win +10 เพียง 1 แถวใน ledger จำลอง, ไม่มี relay binding เก่าหรือคำสั่งค้าง. หยุดสอง process และล้าง schemas/roles/sessions 0/0/0. [ผล JSON](rematch-native/result.json).
- เวลาตัวอย่าง local: join 319 ms; resume 3 ms; rematch 349 ms; roll 275/103/226 ms. เป็นตัวอย่างกลุ่มเดียว ไม่ใช่ p95 หรือผล Hosted.
- Harness ใช้ roster, crypto tickets, dice คงที่, จุดเริ่มใกล้เส้นชัย และ ledger ที่แยกจริงภายใน PostgreSQL loopback เพื่อพิสูจน์ขอบเขตจบเกมแบบทำซ้ำได้. ไม่ใช่หลักฐานเกมเต็มแบบสุ่ม, ไม่เปิดการจ่ายเงินจริง, ไม่เปลี่ยน Supabase/Railway/Production และเพิ่มค่าใช้จ่าย **$0**.
- P0–P6 โค้ด/ทดสอบ/พร้อมเปิดจริง: **100/100/n/a, 90/95/80, 90/98/65, 88/98/46, 76/95/77, 99/99/30, 0/0/0**. รวม **79.20/87.35/55.37** คงเดิมจนยืนยัน native หลายห้องกับ hosted sustained. 1h/6h/24h และ 10,000 CCU ยังไม่ทดสอบ.

## ทำซ้ำเฉพาะ fixture นี้
จาก checkout ของรุ่น `c9362944` และกำหนด `PGBIN` ไปที่ native PostgreSQL 17:
```sh
export LUCKY_SOAK_BASE_RUNTIME=/path/to/sg100-checkout/private-sg100-dist
export LUCKY_SOAK_BASE_CATALOG=/path/to/sg100-checkout/qa/p5-hosted-100-candidate/catalog
# ติดตั้ง dependency จาก lockfile ของรุ่นฐานก่อน
export NODE_PATH="$LUCKY_SOAK_BASE_RUNTIME/node_modules"
bash qa/p5-hosted-sustained-readiness/rematch-native/verify-local.sh --control # คาดว่า rematch ไม่ผ่าน
bash qa/p5-hosted-sustained-readiness/rematch-native/verify-local.sh
```

## ขั้นถัดไป
ทำแบบหมุนแมตช์หลายห้องแบบสลับเวลาจบ เพื่อวัดคิวเมื่อต้องเปิดห้องใหม่ไปพร้อมกับห้องเดิมที่กำลังเล่น วัด relay และ DB growth ในรุ่นแยกพร้อม stop gate. หลังผ่านจึงตรึง candidate 1h และประเมินงบใหม่. จาก Hosted 100/25 เวลาพร้อมทั้งกลุ่มยาวขึ้นมากกว่าความหน่วงทอย ไม่ควรเพิ่ม replica อย่างเดียวก่อนวัดเวลารอ matcher ที่มี advisory lock ร่วมและ DB pool.

## ตรวจต่อ: สลับแมตช์ขณะอีกห้องกำลังเล่น

เพิ่มผู้เล่นจำลองเป็น 8 UID. ห้องที่สองยังทอยได้ระหว่างที่ห้องแรกเริ่มแมตช์ใหม่ โดย state ไม่ปะปนกัน. DB มี 3 room IDs, 4 receipts รวม, ชนะ +10 ครั้งเดียว และ relay เก่า 0. Resume 2 ms / rematch 298 ms เป็นตัวอย่าง local เท่านั้น; ทดสอบ 1/1, เพิ่ม $0. [หลักฐานขณะสองห้อง active](rematch-native/parallel-result.json). รุ่น test ล่าสุดครอบคลุมกรณีนี้ด้วย คงผล control เดิมแยกไว้.
