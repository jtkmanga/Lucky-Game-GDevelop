# P5: แยกเวลาจัดที่นั่ง Free4 ออกจากการเล่นต่อเนื่อง

วัด catalog และ [ตัวจัดคิวจากรุ่น `edeb2f3f`](https://github.com/jtkmanga/Lucky-Game-GDevelop/blob/edeb2f3f57677b0c0f2a2e553ea72abbafde1dff/private-sgsoak-dist/backend/railway/shared-free-queue.cjs) ใน PostgreSQL 17.12 ชั่วคราวบน loopback, $0. ไม่มีการ deploy หรือแตะ Railway/Supabase จริง. ตัววัดใช้ allocator 2 worker, pool 2 connection, ไม่เกิน 8 registrations และ 1 allocation ต่อ worker ต่อรอบ รอ 100 ms ก่อนแต่ละรอบ. ใช้ฐานใหม่และ 100 ID จำลองต่อกรณี ทดสอบส่งพร้อมกันกับส่งทีละ 20 ทุก 500 ms

| กรณี | จากมาถึงที่นั่งบันทึกสำเร็จ p95 | เวลารวมถึงครบ 100 | Deferred / ยังไม่ครบ 4 คน |
|---|---:|---:|---:|
| Burst 100 | 1,977 ms | 2,079 ms | 13 / 0 |
| Cohorts 20 × 5 | 380 ms | 2,380 ms | 10 / 8 |

ทั้งสองกรณีผ่านการตรวจ 25 ห้อง / 100 ที่นั่ง, FIFO ตามลำดับเข้าคิวจริง, generation ตรง, ไม่มีที่นั่งซ้ำและไม่มีรายการค้าง. Burst มี 44 ที่นั่งที่ 1 วินาทีและ 96 ที่นั่งที่ 2 วินาที; cohorts มี 40 และ 80 ตามลำดับ. p95 เวลาคำสั่งขอล็อก register 2.400/1.915 ms และ allocate ที่สำเร็จ 0.295/0.248 ms (burst/cohorts). p95 จากได้ ACK ของคำสั่งล็อกจนได้ ACK ของ COMMIT: register 2.361/2.261 ms และ allocate สำเร็จ 8.017/7.014 ms. ค่า ACK-to-ACK เป็น proxy ไม่ใช่เวลาที่ PostgreSQL ถือล็อกจริง; ค่า lock query รวมรอบส่งคำสั่งและผล. Deferred คือ try-lock ไม่สำเร็จ ไม่ใช่ผู้เล่นหลุดและไม่ใช่เวลารอล็อกของคำสั่งนั้น. อ้างอิง [ความหมาย advisory lock ใน PostgreSQL](https://www.postgresql.org/docs/17/functions-admin.html#FUNCTIONS-ADVISORY-LOCKS) และ [หลักฐานดิบ](queue-lock-benchmark.json).

**ขอบเขต:** นับเมื่อที่นั่งบันทึกลงฐานข้อมูลแล้วเท่านั้น ไม่ได้รวม Google Auth, WebSocket, การ bind ผู้เล่น, เริ่มเวลาเทิร์น หรือรับ first playable state. ไม่คาดการณ์เวลาจริงที่ 1,000 ผู้เล่นจากผลนี้. รอบ 100/25 ที่เสนอและ P0–P6 ไม่เปลี่ยน

**ใช้กับรุ่นขยาย:** แยกรอบ ramp ออกจาก cold-join burst แบบจำกัด. เก็บฐานข้อมูลถึงที่นั่งและเวลาถึง first playable state แยกกัน. สำหรับ 1,000 คน / 250 ห้อง ล็อกเดียวมีเวลารวมขั้นต่ำเชิงแบบจำลอง `1000×mean register hold + 250×mean allocate hold` (ไม่รวมการล็อกงานอื่น). ตัวอย่าง 10/20 ms ให้ 15 วินาที; 15/30 ms ให้ 22.5 วินาที เกิน boot 20 วินาทีของตัวรัน 100 คนก่อนนับขั้นอื่น. นี่เป็นสถานการณ์สมมติ ไม่ใช่ latency ของ Staging. อย่าคัดลอก 20 วินาทีไปเป็นเกณฑ์ของ 1,000 โดยไม่ระบุอัตราเข้า, topology และเวลาทดสอบที่อนุมัติ

**ทำซ้ำ:** ใช้ PostgreSQL 17 binaries, Node และ `pg` ในเครื่องผู้ใช้ปกติ. ตั้ง `PGBIN`, `NODE_PATH`, `LUCKY_REHEARSAL_RUNTIME` เป็นโฟลเดอร์ `private-sgsoak-dist` ของรุ่นข้างต้น (มีโฟลเดอร์ `catalog` จาก `qa/p5-private-sgsoak/catalog` อยู่ข้างกัน) แล้วรัน `LUCKY_QUEUE_SCENARIO=burst bash qa/p5-hosted-sustained-readiness/test/run-queue-lock-bench.sh` และซ้ำโดยใช้ `cohorts`. เตรียมฐานและลบทิ้งอัตโนมัติเมื่อจบ
