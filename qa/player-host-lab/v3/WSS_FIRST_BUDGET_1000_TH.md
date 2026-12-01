# WSS-first — ต้นทุนรวม 10,000 CCU และเพดาน 1,000 บาท

> **ขอบเขตสำคัญ:** ฿790–853 สำหรับ 31 วันใช้ PG ตอนจบแมตช์เท่านั้น ไม่รวมการบันทึกทุกตาก่อน broadcast ตาม Master Plan. ดู [ผลวัด durable journal และสัดส่วน VIP2](../durable-wire-lab/DURABLE_WIRE_BUDGET_TH.md); ยังยืนยันงบ ฿1,000 สำหรับเส้นทาง durable จริงไม่ได้.


## ตัวเลขที่ยืนยันได้
- Supabase organization เป็น Free. Usage อ่านอย่างเดียว 1 ธ.ค. 2026 รอบ 25 พ.ย.–25 ธ.ค. 2026: uncached egress **8.676/5 GB (174%)**; ตัวกรองแสดง 8.676 GB ที่ Staging ตามความละเอียดหน้า. Cached egress 0/5 GB, Auth 9/50,000 MAU. แบนเนอร์เตือนอาจจำกัดโครงการ **31 ธ.ค. 2026** หากองค์กรยังเกินโควตา (อาจตอบ 402). ไม่ query ข้อมูลเกม, ไม่ deploy, ไม่เปลี่ยน Billing และไม่มีค่าใช้จ่ายเพิ่ม. ค่าที่เกินไปแล้วไม่ลดลงย้อนหลัง; ต้องดู cycle ใหม่และสถานะ grace ก่อนเปิดงาน hosted ที่แตะ DB.
- [Supabase pricing](https://supabase.com/pricing) / [egress rules](https://supabase.com/kb/faqs/platform/egress-cost): Free $0, 5 GB uncached + 5 GB cached (แยกกันและแชร์ทั้งองค์กร), DB 500 MB ต่อโปรเจกต์, Auth 50,000 MAU; ไม่มี auto-pay overage บน Free แต่ใช้เกินอาจถูกจำกัด. Pro เริ่ม $25/เดือน ยังไม่รวม overage/compute/add-ons ที่อาจเกิด.
- [Railway rates](https://docs.railway.com/pricing/plans#resource-usage-pricing): $20/vCPU-month, $10/GB RAM-month, $0.05/GB outbound. Hobby $5 รวม usage credit จึงไม่บวก $5 ซ้ำในแบบจำลองที่ usage สูงกว่า $5; ไม่ใช่การสมัครแพ็กเกจ. [Railway tax](https://docs.railway.com/pricing/faqs) / [Supabase tax](https://supabase.com/docs/guides/platform/billing-faq#taxes) ขึ้นกับข้อมูลเรียกเก็บและกฎที่เกี่ยวข้อง; ยังไม่ยืนยัน invoice หรือค่า FX จากผู้ออกบัตร.
- [ธปท. 1 ธ.ค. 2026](https://app.bot.or.th/BTWS_STAT/statistics/ReportPage.aspx?language=eng&reportID=123): ใช้อัตราขาย 34.0574 บาท/USD ในแบบจำลอง. เผื่อ VAT ไทย 7% ตาม [พระราชกฤษฎีกา 807 ตามสรุปในเอกสาร ก.ล.ต.](https://market.sec.or.th/public/idisc/Download?FILEID=dat%2Fnews%2F202611%2F0016NWS161120261709201570E.pdf#page=9) ไม่ถือว่าจ่ายจริงที่อัตรานี้. 31 วันเผื่อ FX/ค่าบัตรอีก 3% เป็นสมมติฐาน ไม่ใช่ค่าธรรมเนียมบัญชีที่ตรวจแล้ว.

## แบบจำลอง ไม่ใช่บิลหรือผลทดสอบเดือนจริง
ใช้ [model V3](model.json) เกม WSS ทั้งหมด/ไม่ใช้ TURN, 10,000 CCU เฉลี่ยตลอดวัน, 4 คนต่อห้อง, 65 ตาต่อแมตช์, อัตรา compact packet จาก lab ไม่ใช่ QA JSON; ค่า CPU/RAM และ settlement traffic ยังเป็นสมมติฐาน.
| กรณี | ต้นทุนรวมที่ประมาณ |
|---|---:|
| 30 วัน / 10 วิ/ตา / Supabase Free / VAT เผื่อ 7% | ฿743–802 |
| 31 วัน / 10 วิ/ตา / Free / VAT เผื่อ 7% + FX buffer 3% | ฿790–853 (เหลือ ฿147–210) |
| 30 วัน / 10 วิ/ตา / Supabase Pro ตั้งต้น + VAT 7% | ฿1,654–1,713 ก่อน overage |
| 31 วันแบบเผื่อ / 10 วิ/ตา / Pro ตั้งต้น | ฿1,729–1,792 ก่อน overage |
| 31 วันแบบเผื่อ / 5 วิ/ตา / Free | ฿1,389–1,451 (เกินงบ) |

ช่วงตัวเลขเป็น control แบบบางและแบบเดิม ไม่ใช่ความผันผวนของราคาที่รับประกัน. 30 วันกรณี 10s CPU 0.10 ตัว, RAM 0.32 GB, Railway roll egress 277.34 GB, control 15.12–47.52 GB, DB upload 11.10 GB; Supabase downstream ที่โมเดลคิด ~1.70 GB ยังไม่รวม Auth refresh, การอ่านซ้ำ, ช่วง reconnect, logs หรือ traffic ข้ามโครงการ. ไม่รวมค่าเพิ่มของ HA/หลาย replicas, provider add-ons, paid domain/monitoring/backup หรือ Supabase overages; ไม่กำหนดค่าเหล่านี้เป็นศูนย์โดยอัตโนมัติ. ใช้ default platform domain / no TURN / ไม่มีแพ็กเกจใหม่เป็นฐาน. ไม่เปลี่ยนเวลาเกมเพื่อทำให้แบบจำลองผ่าน. สคริปต์ [wss-budget-1000.py](wss-budget-1000.py) รัน assertion 16 scenarios ผ่าน รวม 30/31 วัน และ 5s/10s; พร้อม budget DB และ MAU ต่อรอบ.

## ประตูตรวจรับ
- **ราคาอยู่ในงบตามเงื่อนไขเท่านั้น ไม่ยืนยันความจุหรือราคาเปิดจริง; current Free headroom = 0.** ที่ ~9.97M matches/30d หรือ 10.30M/31d, กัน uncached 1 GB สำหรับ Auth/งานอื่น เหลือเฉลี่ย ~401/388 bytes ต่อผลแมตช์. 10,000 CCU ไม่เท่ากับ 10,000 MAU: ถ้า 1 session ต่อบัญชี, 30/31 วันต้องเล่นเฉลี่ยอย่างน้อย 144/148.8 ชม. ต่อ active account เพื่อให้ไม่เกิน Free 50K (ยังไม่รวม auth-only/โปรเจกต์อื่น). ตรวจขนาด DB, WAL และ retention/correctness แยกด้วย [PostgreSQL proof](../storage-lab/STORAGE_AND_MAU_TH.md).
- ใช้ Railway WebSocket เป็นเส้นทางหลักและทดสอบ **WSS-only** เต็มเงื่อนไข. ปิด P2P เป็นค่าเริ่มต้นของ candidate ที่ใช้ตรวจรับ ไม่ลบทิ้ง ไม่บังคับผ่าน WAN P2P และไม่เปิด TURN. ไม่ใช่ production toggle หรือ deploy รอบนี้.
- ขั้นต่อไป: แยกวัด bytes จาก settlement/auth/read/reconnect โดยใช้ fixture ในเครื่องก่อน, รักษาคะแนน idempotent และ resume; reuse ผลเดิมก่อนเลือก load เพิ่ม. ก่อนรัน staging ที่แตะ DB ต้องยืนยันเดือนใหม่มี egress headroom และไม่มีข้อจำกัด; ก่อนอนุมัติเปิดต้องมี load evidence 100→1K→5K→10K ตามช่องว่างหลักฐาน, วัด CPU/RAM/egress/latency/error/correctness, soak หลายระดับ, และค่าบน invoice + reserve รวมไม่เกิน 1,000. งบรายเดือนเป็นเพดานวางแผน ไม่ใช่สิทธิ์ใช้เงิน.
- P0–P6 โค้ด/ทดสอบ/พร้อมจริง (%) ยัง 100/100/N/A, 90/95/80, 90/98/65, 88/98/46, 76/95/77, 99/99/30, 0/0/0; รวม 79.20/87.35/55.37. ไม่ใช้โมเดลยก readiness.
