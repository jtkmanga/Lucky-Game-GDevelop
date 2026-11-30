# P5: งบการเชื่อมต่อฐานข้อมูลสำหรับทดสอบ 1,000 คน

**สถานะ:** คำนวณเพดานจากโค้ดที่ใช้จริงและทดสอบแบบจำลองออฟไลน์ ยังไม่ได้เลือกหรือเปิด topology บน Railway ไม่เปลี่ยนค่า Supabase ไม่เพิ่มค่าใช้จ่ายหรือเปอร์เซ็นต์ความพร้อมเปิดจริง

## สิ่งที่ยืนยันได้
- รุ่น [`67f8d64c`](https://github.com/jtkmanga/Lucky-Game-GDevelop/blob/67f8d64ca94522d61db7fbedd3684d545a08f18f/private-sgsoak-dist/private-entry.cjs#L19-L43) ใช้ Supavisor **session mode** พอร์ต 5432, 3 ช่องต่อ listener, 1 ช่อง health บนฝั่ง A ด้วย role เดียวกัน และ runner ไม่มีสิทธิ์เชื่อมฐานข้อมูล. Preflight เปิด client ชั่วคราวก่อนเปิด service. แพ็กเกจเดิมจำกัด 50 socket ต่อ listener; ไม่ใช่ขีดสูงสุดของ Railway
- [Supabase: ค่าเริ่มต้น Nano/Free](https://supabase.com/docs/guides/platform/compute-and-disk#postgres-replication-slots-wal-senders-and-connections) ระบุ 60 การเชื่อมต่อฐานข้อมูล, 200 client ฝั่ง pooler และ Pool Size 15. ใน [session mode](https://supabase.com/docs/guides/database/prisma/prisma-troubleshooting#max-client-connections-reached) Pool Size จำกัดแยกตามคู่ database/role; 200 ไม่ใช่เพดานของ writer role เดียว
- Staging ตรวจแบบอ่านอย่างเดียวเวลา 06:03 UTC โดยประมาณ: `max_connections=60`, reserved 3 สำหรับ superuser และ additional reserved 0, เห็น client backend อื่น 4 รายการ (active 0) ณ เวลาที่อ่าน ไม่นับ session ของการอ่านนี้. เป็นจุดเดียว ไม่ใช่ยอดสูงสุด และ PostgreSQL ไม่ได้บอก effective Pool Size ของ Supavisor ผ่านค่าดังกล่าว

## เปรียบเทียบเพื่อเลือกแบบทดลอง ไม่ใช่สเปก deploy
| Listener × ช่องต่อเครื่อง | อย่างต่ำ socket/เครื่องเมื่อกระจายเท่ากัน | steady (รวม health) | overlap 1 listener | overlap + preflight อีก 1 |
|---|---:|---:|---:|---:|
| 20 × 3 (ใช้ cap เดิม) | 50 | 61 | 64 | 65 |
| 4 × 2 | 250 | 9 | 11 | 12 |
| 5 × 2 | 200 | 11 | 13 | 14 |
| 4 × 3 | 250 | 13 | 16 | 17 |

ค่าคอลัมน์ท้ายเป็นกรณีเผื่อ preflight เพิ่มหนึ่ง session ที่เกิดพร้อม pool เต็ม ไม่ใช่การอ้างว่า preflight ของ process เดียวกันทับกับ pool ของตัวเอง. ถ้า health สองตัวทับกัน ให้บวกอีก 1 หรือยืนยันว่ามีตัวเดียว. แบบคง cap เดิมเกินแม้เพดานฐานข้อมูลก่อนนับ service อื่น; ส่วน 4 × 3 เกินค่า Pool Size เริ่มต้นเมื่อมี replacement. ตัวเลือกที่ใช้ 2 ช่องยังต้องยืนยันค่าจริง, เผื่อการกระจายตัวไม่เท่ากัน และต้องไม่สมมติว่าทุก socket มี connection ฐานข้อมูลเฉพาะของตัวเอง

## ผลซ้อมรอช่องเชื่อมต่อ (ออฟไลน์)
รัน `node qa/p5-hosted-sustained-readiness/operator/session-pool-model.cjs`. แบบจำลอง FIFO ต่อ listener 120 งาน, 40 checkout/s โดยเทียบกระจายทุก 25 ms กับกระจุก 10 งานทุก 250 ms. เมื่อมี 2 ช่องและถือช่อง 40 ms ต่อครั้ง เวลารอ p95 เพิ่มจาก 0 เป็น 160 ms; ถ้าถือช่อง 100 ms, p95 เพิ่มจาก 2,800 เป็น 2,900 ms และรอสูงสุด 3,150 ms ในแบบกระจุก. รุ่นเดิมตั้ง timeout การเชื่อมต่อ 3,000 ms. ตัวเลขนี้ใช้ชี้จุดเสี่ยงเท่านั้น แบบจำลองไม่จำลอง timeout, transaction, network, Supavisor หรือสมรรถนะของเกม และ 40 checkout/s ไม่ใช่ค่าที่วัดได้จากโฮสต์

## ใช้ตัดสินใจก่อนเสนอรอบจริง
1. อ่านค่า Pool Size ที่มีผลจากการตั้งค่าอย่างเดียว และเก็บ baseline session usage ของ Staging ในช่วงเวลาที่เทียบได้. เผื่อช่องสำหรับ health, preflight, overlap, session ที่ยังไม่หมดอายุ และบริการประจำ. ไม่ปรับแผนจ่ายเงินหรือเปลี่ยน pooling mode เพื่อผ่านการตรวจนี้
2. ซ้อมด้วย pg/node ของ fixture จริงแบบ local: วัด checkout แยกจากเวลาถือ connection และเวลารัน SQL พร้อมจำนวนงานรอและ timeout แยกตาม listener. ทดสอบ cold join, steady turns, rematch burst, routing skew และ replacement overlap; ใช้ผลเลือก 4 × 2 เทียบ 5 × 2 โดยเริ่มจากจำนวนน้อยกว่า
3. ถ้าเพิ่มเพดาน socket ต่อ listener ต้องทดสอบการรับและกระจายโหลด (รวม health/observer) ใหม่ ไม่ใช้หลักฐาน 50 socket เป็นหลักฐาน 200–250 socket. ยังไม่รัน hosted 1,000 คนจนกว่าจะปิดข้อมูลจำลองรอบก่อนและได้รับอนุมัติขอบเขตของรอบใหม่
