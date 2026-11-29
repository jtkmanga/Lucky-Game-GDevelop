# P5: Free4 turnover 100 ผู้เล่น / 25 ห้องใน Native PG17

ฐานเกมทดสอบ `c9362944` กับ patch Free4 terminal cleanup จาก [ผล rematch ก่อนหน้า](REMATCH_NATIVE_TH.md). ไม่รัน Singapore 100 แบบเดิมซ้ำ. รอบนี้ทดสอบภาระที่ต่างกัน: จบห้องเดิมทีละ 5 ห้อง ใน 5 wave, รักษา socket ของผู้เล่นทั้ง 100 คนและเริ่มห้องใหม่ ระหว่างที่อีก 20 ห้องยังอยู่ในเกม (หลังจบแต่ละ wave กลับมาครบ 25 active). ไม่มี process/เครือข่ายนอก loopback.

- **ผ่าน 1/1:** 25 ห้องแรก + 25 ห้องใหม่, 500 states ตรงข้ามสอง listener, 75 durable rolls, 25 win ledger แถวละ +10 ตรง UID ผู้ชนะ, ไม่มี old relay bindings/command/queue ค้าง. ห้องแรกข้าม listener 25 ห้อง และห้องใหม่ 20 ห้อง. ใช้จุดเริ่มใกล้จบและลูกเต๋าคงที่เพื่อทดสอบจุดเปลี่ยนแมตช์ ไม่ใช่ผลเล่นเต็มเกมแบบสุ่ม. [ตัวเลขดิบ](rematch-native/staggered-result.json).
- p95 (local): join **1,845 ms** (100 seat samples), rematch **574 ms** (100 seat samples), roll **355 ms** (50 room-turns), terminal roll **255 ms** (25 room-turns). 5 waves จบใน **9.237 s** นับจากเริ่มส่ง join. ไม่เทียบเป็น improvement ต่อ hosted p95 เพราะสภาพแวดล้อม ชนิดตัวอย่าง และ workload ต่างกัน.
- Test DDL รักษา 100 UID, 25 active + 50 total room IDs, 50 sockets/listener, และ fake ledger ใน disposable PG เท่านั้น. ฐาน/บัญชี test ล้าง 0/0/0, ทั้ง 2 listeners หยุด. เพิ่ม **$0** ไม่แตะ Railway, Supabase, Production, UI v12 หรือเงินจริง.
- [เริ่มตรวจเกณฑ์หยุดรอบ 1h](soak-stop.cjs) offline **2/2**: เมื่อเกินเวลา/ขอบเขต, ข้อมูลขาด, ตรวจพบ state ไม่ตรงกัน หรือ operator สั่งหยุด จะสั่ง STOP; ยังไม่ผูกกับ provider API / deployment guard. ต้องมี watchdog นอกตัว runner และ DB cap ด้วย; unit tests ไม่แทนการพิสูจน์บน Railway.
- P0–P6 (โค้ด/ทดสอบ/พร้อมเปิดจริง) **100/100/n/a, 90/95/80, 90/98/65, 88/98/46, 76/95/77, 99/99/30, 0/0/0**. รวม **79.20/87.35/55.37** คงเดิม. 1h/6h/24h และ 10,000 CCU ยังไม่รัน.

ทำซ้ำด้วยคำสั่งจาก [native fixture เดิม](REMATCH_NATIVE_TH.md) โดยเติม `LUCKY_REHEARSAL_MODE=staggered` หน้า `bash …/verify-local.sh`. คำสั่ง stop unit: `node --test qa/p5-hosted-sustained-readiness/soak-stop.test.cjs`.

ขั้นถัดไป: ผูกตัวนับอิสระกับ fixture แยกสำหรับ 1h, ทดสอบทั้ง quiet/no progress, reconnect budget และการหยุดเมื่อเกิด divergence จริง ก่อนเตรียม hosted release SHA และงบรอบใหม่. ไม่ทดลอง 10,000 คนกับระบบปัจจุบันจนกว่าจะวัดและลดการรอ shared queue/DB จาก milestone กลาง.
