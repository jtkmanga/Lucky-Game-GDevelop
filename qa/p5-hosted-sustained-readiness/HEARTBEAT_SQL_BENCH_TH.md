# P5: วัดต้นทุน SQL ที่ระบบเฝ้าระวังฐานข้อมูลใช้

รันบน PostgreSQL 17 ชั่วคราวที่ loopback เท่านั้น ใช้ SQL และแค็ตตาล็อกแบบจำกัดขอบเขตของรุ่น [`edeb2f3f`](https://github.com/jtkmanga/Lucky-Game-GDevelop/commit/edeb2f3f57677b0c0f2a2e553ea72abbafde1dff) โดยใช้สิทธิ์ writer แบบ RLS จริง. 225 ห้อง (25 กำลังเล่น), รูปข้อมูลเกมจากกติกาเดิม, เขียนสังเคราะห์ราว 5 transactions/s จากอีก connection. ต่อระดับวัด response 32 ครั้งและ EXPLAIN 5 ครั้ง; EXPLAIN ทำหลังหยุด writer. ตารางแต่ละจุดระบุจำนวน receipts เมื่ออ่านจบรอบ; ระดับว่างเริ่มที่ 0.

| receipts | p95 checkout (ms) | p95 response SQL เดิม (ms) | EXPLAIN median เดิม (ms) | shared hit blocks เดิม/ตัวนับ | p95 response SQL ตัวนับ (ms) |
|---:|---:|---:|---:|---:|---:|
| 7 | 2.582 | 4.728 | 1.209 | 1018/990 | 2.619 |
| 2008 | 0.144 | 11.732 | 9.278 | 9358/993 | 1.989 |
| 17919 | 0.132 | 100.089 | 73.644 | 75670/1009 | 2.099 |

ใกล้เพดาน 18,000 SQL เดิมมี p95 ~100 ms, EXPLAIN median 73.6 ms; ตัวเทียบ reading counter ~2.1 ms. Shared buffers อุ่น ไม่พบ disk read; session ใหม่แบบ local (ไม่ใช่ TLS/Supavisor) 4.7–7.5 ms. ทุกคำอ่านระหว่างเขียนจับคู่ revision กับ receipts ตรงกัน. ผลนี้แสดงว่า full count โตตามปริมาณข้อมูล แต่ **ไม่ใช่หลักฐานสาเหตุ** ที่ Railway พลาดรอบก่อน และไม่ยืนยันจำนวนผู้เล่นที่รองรับ.

**ข้อสรุป:** คงการอ่านตรวจอิสระแบบเดิมและ exact SHA ในการตรวจรับ 100/25 รอบถัดไป. หากขยายโหลด ให้แยกวัดตัวนับแบบใช้บ่อยกับ full count แบบอิสระที่ความถี่ต่ำกว่า โดยต้องทดสอบการจับ counter drift, error/retry และสิทธิ์อ่านเฉพาะ role ก่อนใช้. สิทธิ์อ่าน counter เพิ่มเฉพาะฐานในเครื่องเพื่อเทียบ ไม่เปลี่ยนโค้ด deploy, Supabase, Railway หรือ Production, **$0 เพิ่ม** และไม่ปรับ readiness 55.37%.

ทำซ้ำด้วย `test/run-hb-bench.sh` จากเอกสารนี้ ตั้ง `LUCKY_REHEARSAL_MODE=hb-bench`, `LUCKY_REHEARSAL_FIXTURE` ไปที่ `qa/p5-private-sgsoak` ของรุ่นด้านบน, `LUCKY_REHEARSAL_RUNTIME` ไปที่ `private-sgsoak-dist`, `PGBIN` และ dependencies PostgreSQL 17/Node. [ข้อมูลดิบสรุป](heartbeat-sql-benchmark.json).
