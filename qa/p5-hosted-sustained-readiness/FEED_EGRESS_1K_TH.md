# P5: จำกัดการส่งข้อมูลจาก Supabase ก่อนรอบ 1,000 คน

**สถานะ:** ใช้คลาสเดิมจากรุ่น Railway `67f8d64c` และนำ [patch ที่เคยซ้อม](https://github.com/jtkmanga/Lucky-Game-GDevelop/blob/fa2293deacb0c8f1c08d316f9945387ac31be946/qa/P5_FREE4_FEED_PROJECTION_LAB.md) มาปรับชื่อ schema ในสำเนา QA. ทดสอบ SQL กับ PostgreSQL 17 ในเครื่อง **1/1 ผ่าน**. ไม่ deploy, ไม่แก้ Staging, ไม่เพิ่มค่าใช้จ่ายหรือเปลี่ยนผล 100 คน และยังไม่ได้ตรวจเพดานคงเหลือของบัญชี.

## ผลที่วัด
สร้าง 25 ห้อง/100 UID จำลองด้วย scoped writer และ catalog fixture; ใช้ revision 0/20/80. เปรียบเทียบ SQL เดิมกับ projection โดยส่ง revision ที่ส่งถึงผู้เล่นแล้ว และคืน metadata เดิมแต่ไม่คืน state/outcome ถ้าไม่เปลี่ยน. เวลาต่อ sample รวม local query และ decode ข้อความ; สลับลำดับและเก็บ 20 ตัวอย่างต่อแบบต่อ mix. ตารางใช้ PostgreSQL text DataRow bytes ไม่รวม message อื่น, TLS, traffic อื่น หรือ metering.

| จำนวนแถว / ต้องใช้ state ใหม่ | ไบต์เดิม → projection | p95 local, ms เดิม → projection |
|---|---:|---:|
| 25 / 0 | 123942 → 4019 | 2.352 → 1.831 |
| 25 / 3 | 123942 → 18920 | 3.025 → 2.111 |
| 25 / 7 | 123942 → 34536 | 2.23 → 1.755 |
| 25 / 25 | 123942 → 123942 | 2.32 → 2.464 |
| 50 / 0 | 247884 → 8038 | 3.594 → 2.12 |
| 50 / 5 | 247884 → 34482 | 3.92 → 2.291 |
| 50 / 13 | 247884 → 68357 | 3.836 → 4.58 |
| 50 / 50 | 247884 → 247884 | 3.171 → 3.571 |

ตรวจผ่านเพิ่มเติม: ผู้เล่นผิดห้องไม่เห็น state, rev0 แบบ cursor NULL ยังได้กระดาน, gap ส่งเต็ม, epoch ใหม่ใน revision เดิมยังได้ metadata/สัญญาณ recover แต่ไม่ส่ง state ซ้ำ, ไม่คืน lease หมดถ้าไม่ได้ขอ recover, ไม่คืนห้อง cutoff และส่ง terminal state กับ win outcome ได้เมื่อ cursor เก่ากว่า. เปลี่ยน cursor ฝั่ง listener ในสำเนาด้วย แต่ในรอบนี้ตรวจ syntax ฝั่งนั้นเท่านั้น ไม่ได้ทดสอบ WebSocket/timing กับ patch ที่ปรับแล้ว.

## ผลต่อขอบเขตทดสอบ
สมมติ 469 remote observers ต่อเนื่องที่ 275 ms/cycle (ยังเป็นแบบจำลอง [routing](./OBSERVER_BUDGET_1K_TH.md) และเกิน cap เดิม). ถ้าใช้ขนาดแถวชุด 50 แถว ปริมาณผลลัพธ์เฉพาะ feed ประมาณ **30.44 GB/ชั่วโมง** แบบเดิม เทียบกับ **0.99 GB** ถ้าไม่มี revision ใหม่, **4.23 GB** ถ้าใหม่ 10%, และ **8.39 GB** ถ้าใหม่ 26%. คำนวณ `observers × 3,600,000 / cycle_ms × bytes_per_row / 1e9` ไม่ใช่ค่าบิลหรือ forecast. ทุกแถวใหม่ไม่มีประโยชน์จาก projection; ยังไม่ได้วัดสัดส่วน fresh ภายใต้การเล่นจริง.

Supabase แยก [Shared Pooler Egress](https://supabase.com/docs/guides/platform/manage-your-usage/egress#shared-pooler-egress) และระบุ quota Free 5 GB สำหรับ uncached egress. ค่านี้ใช้ร่วมทั้ง organization ไม่ใช่วงเงินเฉพาะรอบนี้. ก่อนเสนอระยะเวลาบนโฮสต์ ต้องตรวจ usage/cycle จริง, กันส่วนเผื่อ traffic ประจำและส่วน overhead, วัด fresh share/bytes จาก mixed-age room และใช้งบไบต์ที่กำหนดพร้อมเพดานเวลา; ไม่สมมติว่าการใช้ Railway ต่ำแปลว่า quota Supabase พอ.

## ทำซ้ำแบบออฟไลน์
ใช้สำเนา `private-sgsoak-dist` ของรุ่น `67f8d64c` สองชุด (baseline และ variant), ใช้ `patch --fuzz=0 -p1` จาก root ของ variant กับ [diff](./operator/feed-projection/room-feed.patch). วาง [run.sh](./operator/feed-projection/run.sh) และ [test](./operator/feed-projection/feed-projection.test.cjs) ในโฟลเดอร์ `test/` ข้าง `catalog/` ของ fixture รอบ 100 คน. ตั้ง `PGBIN` เป็น PostgreSQL 17 bin, `NODE_PATH` ให้พบ pg, `LUCKY_REHEARSAL_BASE` และ `LUCKY_REHEARSAL_RUNTIME` เป็นพาธเต็มของ baseline/variant แล้วรัน `bash test/run.sh`. สคริปต์สร้างและปิด DB ทิ้งบน loopback เท่านั้น. ถัดไปทดสอบ WebSocket และวัด mixed workload ในเครื่องก่อนเสนอรอบ hosted.
