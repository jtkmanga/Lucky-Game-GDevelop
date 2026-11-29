# P5: วัดการรอล็อกตัวนับ receipt ก่อนขยายเป็น 1,000 ผู้เล่น

วัดบน PostgreSQL 17.12 แบบ disposable ที่ `127.0.0.1`, $0. ไม่ใช้ Railway หรือ Supabase จริง ไม่แก้แพ็กเกจที่เสนอ `edeb2f3f`, เกณฑ์ 100/25, UI v12 หรือ Production. ผลนี้เป็นการทดสอบธุรกรรม ไม่ใช่การรับรอง 1,000 ผู้เล่นหรือการทดสอบต่อเนื่องหนึ่งชั่วโมง

ใช้ catalog และ `commitFencedTurn` ของ `edeb2f3f` โดยตรวจ byte-for-byte กับ GitHub. ใช้ 25 ห้อง, 100 synthetic IDs, pool สูงสุด 16, 240 ธุรกรรมต่อกรณี, เป้าหมายส่ง 48/s; burst คือ 12 รายการทุก 250 ms. เส้นทาง relay สร้าง command แล้วใช้ authorization และ DELETE จริงใน transaction. กรณี +10/+20 ms จงใจหน่วงฝั่งไคลเอนต์หลัง INSERT receipt และก่อนขั้นถัดไปขณะยังอยู่ใน transaction; ไม่ใช่เวลาที่วัดจาก Railway/Supabase. ตัวสังเกตการณ์ในฐานชั่วคราวอ่าน `pg_stat_activity` ราวทุก 4 ms; จำนวน poll ไม่ใช่จำนวน transaction ที่ไม่ซ้ำ และอาจพลาดการรอสั้น ๆ

| กรณี | p95 INSERT receipt (ms) | p95 fenced turn (ms) | สูงสุดที่รอล็อกพร้อมกันตอนสุ่มวัด |
|---|---:|---:|---:|
| Direct กระจาย | 0.546 | 1.993 | 0 |
| Relay กระจาย | 0.480 | 2.455 | 0 |
| Direct burst | 2.774 | 6.178 | 5 |
| Relay burst | 5.389 | 10.402 | 9 |
| Relay กระจาย +10 ms | 0.505 | 12.802 | 0 |
| Relay กระจาย +20 ms | 4.817 | 27.015 | 1 |
| Relay burst +20 ms | 231.644 | 255.461 | 12 |

ทั้ง 7 กรณีเสร็จครบ: 1,680 receipts = ผลรวม revision = ตัวนับ cap; mailbox เหลือ 0. กรณี burst +20 ms พบการรอประเภท transaction ID / tuple ใน 1,034 จาก 1,106 polls. ค่า `holdLower` ในผลดิบคือช่วงจาก client รับผล INSERT ถึงส่ง COMMIT เท่านั้น ไม่ใช่เวลาถือล็อกจริงทั้งหมด. ดู [ผลดิบ](receipt-lock-benchmark.json) และ [PostgreSQL row locking](https://www.postgresql.org/docs/17/explicit-locking.html#LOCKING-ROWS).

**ข้อสรุปเพื่อการตัดสินใจ:** ที่ 48/s แบบจำลองตัวนับแถวเดียวมีเวลาเฉลี่ยประมาณ 20.8 ms ต่อ transaction ก่อนคิวจะสะสม. ผลทดสอบยืนยันว่า burst และเวลาใน transaction หลัง INSERT ส่งผลต่อการรอ แม้ห้องจะอิสระจากกัน แต่ไม่ได้ยืนยันปัญหานี้เป็นสาเหตุของรอบ Railway 55:27. คงตัวนับเดิมสำหรับรอบ 100/25; สำหรับรุ่นขยายแยกต่างหาก ให้ทดสอบลดช่วงหลัง INSERT ก่อน แล้วค่อยประเมินโควตาแยกตามกลุ่มถ้ายังจำเป็น โดยต้องพิสูจน์ rollback, แย่งช่องสุดท้าย, ปฏิเสธเกิน cap และตรวจผลรวม receipts/revisions/counters อิสระ. ยังต้องอนุมัติขอบเขตและวงเงินก่อนทดสอบ hosted 1,000. ไม่เพิ่มเปอร์เซ็นต์ P0–P6 จากงานนี้

**ทำซ้ำ:** จากสาขาเอกสาร รัน `PGBIN=… NODE_PATH=… LUCKY_REHEARSAL_RUNTIME=… bash qa/p5-hosted-sustained-readiness/test/run-counter-bench.sh` โดยใช้เครื่องผู้ใช้ปกติ (ไม่ใช่ root), binaries PostgreSQL 17, โมดูล Node `pg` และโฟลเดอร์ `private-sgsoak-dist` ของ `edeb2f3f`. วาง catalog จาก `qa/p5-private-sgsoak/catalog` ข้างโฟลเดอร์ runtime ในชื่อ `catalog` เพื่อให้ harness โหลดได้. Harness สร้างและลบ cluster ในเครื่องเอง และให้สิทธิ์ `pg_read_all_stats` เฉพาะ operator ใน cluster ทดสอบ
