# P5: ลด Supabase egress ด้วยการส่งสถานะหลัง PostgreSQL commit

## สิ่งที่เปลี่ยน

ทดลองให้ process เจ้าของห้องส่ง **สถานะที่บันทึกสำเร็จแล้ว** ถึง process เกมอื่นผ่าน private IPC ของชุดทดสอบ (ไม่มี public endpoint). PostgreSQL ยังเป็นแหล่งจริงของสถานะ, lease, receipt และคะแนน; ไม่ย้ายคะแนนไป RAM และไม่ประกาศ turn หาก commit โยน error หรือห้องถูก halt. ผู้รับใช้ข้อมูลสมาชิกจาก PostgreSQL เดิม, ใช้ได้เฉพาะห้องเดียวกัน เจ้าของ/lease epoch ที่เคยยืนยัน และ revision ถัดไปเท่านั้น. ข้าม revision ให้กลับไปอ่าน PostgreSQL; ไม่ให้ IPC สร้างหรือยืด roll proof. ผู้มีสิทธิ์ทอยใช้ cadence DB เดิมที่ 250 ms; ที่นั่งอื่นกระทบยอดโดยมีช่วงพัก 1.25 s (+เวลารอ tick/DB). การส่งแบบ best-effort ไม่บังคับธุรกรรมรอ, จำกัด 4 KiB ต่อข้อความและ 64 รายการที่รอต่อปลายทาง. IPC แล็บไม่ใช่ network adapter ของ Railway.

## A/B ทดสอบจริงภายในเครื่อง

PostgreSQL 17.12 ฐานเดียว, 5 Node listeners, 1,000 WebSocket/250 Free4 ห้อง, 45 วินาทีหลัง ramp แบบเดียวกัน, 100 ตาทอย/วินาทีเป้าหมาย. แยก cluster และสุ่มผลทอยตามปกติ:

| ช่วงวัด | A: อ่าน DB 250 ms | B: ส่งสถานะหลัง commit |
|---|---:|---:|
| DB → listener | 38,505,247 B | 13,339,992 B (**−65.4%**) |
| Listener → DB | 47,695,311 B | 39,136,006 B (−17.9%) |
| p95 / p99 ที่ผลทอยถึงครบสี่ที่นั่ง | 391 / 455 ms | **156 / 207 ms** |
| ผลภายในขอบเวลา | 4,477 / 4,500 | **4,497 / 4,500** |
| ตาทอยใน PostgreSQL = receipts = revisions = counter | 4,500 | 4,500 |
| WAL ที่สร้าง | 19,836,416 B | 19,855,208 B |
| WS payload (ไม่รวม TLS/IP) | 34,867,694 B | 35,358,963 B |

ไม่มีตาทอยผิดพลาด, ไม่มี pool checkout error, writer slots สูงสุดจากการสุ่มวัด 10, ปิดและล้างฐานทั้งสองรอบ. B ย้ายข้อมูลบางส่วนจาก DB ไปเครือข่ายระหว่าง process: ฝั่ง parent ส่ง 18,000 สำเนา รวม JSON 33,743,548 B ไม่รวม IPC overhead. **ไม่ใช่** ลด traffic ทุกช่องรวมกัน; ตัดการอ่าน DB เป็นเป้าหมายหลัก และยังไม่ควร broadcast เต็มกระดานทุก turn บน Railway จริง.

## หลักฐานกู้คืน/ความถูกต้อง

- Unit 5/5: revision ซ้ำ/ย้อนหลัง/ข้าม, ผิดห้อง/owner/epoch, admission ที่ parent ผูกกับ child, payload limit, backpressure และ bus ที่ส่งไม่ถึง.
- 100 ผู้เล่น/25 ห้อง: ส่งสัญญาณหยุด process เกม (SIGKILL) พร้อมตั้งให้ bus ทิ้งทุกข้อความที่ 5; ทิ้งจริง 8/41. กลับที่นั่งเดิม **22/22**, รับ lease ใหม่ภายใน 29.72s และทอยต่อ **4/4 ห้อง**; p95 กลับที่นั่ง 173ms **ไม่เท่ากับพร้อมทอย**. DB มี 16 rolls + 25 timeouts = 41 receipts/revisions/ตัวนับ. DB ปฏิเสธสมาชิกนอกห้องตามชุดทดสอบ; ไม่มี socket error อื่น. ปิดและล้างครบ.
- 100 ผู้เล่น/25 ห้อง สั้น 15s: ทิ้งข้อความ IPC ทั้งหมด 150/150 (0 ถูกส่งออก); PostgreSQL ทำให้ทั้งสี่ที่นั่งเห็นครบ **150/150** และมี 150 durable receipts. p95 1,298ms; 143/150 ทันขอบ (ต่ำกว่า 98%, เป็น fallback ไม่ใช่ SLO ปกติ). ปิดและล้างครบ.

## ลดการส่งระหว่าง listener และผลทดสอบ 5,000 คน

- **ส่งเฉพาะ listener ที่มี observer ของห้องนั้น:** ผ่าน unit เพิ่ม 3/3 และ native 1K/45s แบบเดิม. ส่ง 10,530 สำเนา / 19,717,787 B เทียบกับ 18,000 / 33,743,548 B ของ B (**−41.6%** ไบต์ IPC); PG ขาลง 13,294,897 B, p95/p99 139/179 ms, 4,500 rolls/receipts, 0 roll/pool error. การสมัครรับข้อมูลเป็นแค่ช่องส่ง ไม่แทนการตรวจ UID/lease ก่อนอนุญาตและไม่ส่ง UID หรือ token ทาง IPC. เมื่อส่งหายยังอ่าน DB ตามเดิม.
- **5K cold / 1,250 ห้อง / 150s / 500 opportunities/s, broadcast:** เชื่อมต่อครบ 5,000 แต่ **ไม่ผ่าน**. ตัวตรวจผลทอยเริ่มไม่ตรงอย่างน้อยหนึ่งครั้ง แล้ว harness รุ่นนี้เก็บ error ข้ามห้องต่อจาก error แรก จึงใช้ 688 observations และ p95 426 ms ของกลุ่มนั้นเพื่อตัดสิน SLO ทั้งรอบไม่ได้. ไม่มี rematch ที่รับรอง. DB มี 47,034 rolls + 6,065 timeouts = 53,099 receipts/revisions/counter; ตรวจพบ awards **608/608** (275 win + 333 Lucky Box) ตรงกับ ledger ทุกฟิลด์, missing/extra 0. PG ขาลง 477.15 MB / ขาขึ้น 615.08 MB, IPC JSON 321.80 MB, RSS listener รวมจุดท้าย 1.19 GB, CPU รวมของ 5 listener ~141.7 CPU-s ในรอบวัด; ไม่มี checkout error. ค่าช่วงล้มเหลวไม่ใช่ throughput ที่รองรับ. shell ปิด cluster ตาม trap; ไม่อ้าง routine per-schema cleanup check ที่ไม่ถึง.
- **5K อุ่นก่อน / 250 opportunities/s / ส่งเฉพาะห้อง:** 5,000 sockets คงอยู่, 6,250/6,250 ตาแรก (25s) ผ่าน แต่รอบ 45s **ไม่ผ่าน**. ข้อผิดพลาดแรกที่เห็นคือ readiness ถูกปฏิเสธว่า “ห้องกำลังกู้คืน กรุณารอสักครู่”; ยังไม่ได้แยกว่า proof หมดจาก RTT/คิว หรือ peer/DB อัปเดตต่างจังหวะ. Runner หยุดยิงคำสั่งใหม่หลังพบ error: ทำเสร็จ **7,138** (จาก 11,250 opportunities), 3,935 กำหนดการถูกยกเลิก, 5 ไม่พร้อม; errors ที่นับรวม in-flight ที่ถูกยกเลิก ไม่ใช่ 172 ตาที่เสียจริง. p95 389ms เฉพาะ sample ที่รับรอง, PG ขาลง 46.21 MB/ขาขึ้น 79.58 MB, IPC JSON 32.31 MB, RSS listener รวมปลายรอบ 769 MB, CPU รวม 28.0 CPU-s. มี 12,302 receipts/revisions/counter, รวม 8,420 rolls (อุ่น 1,111) และ 3,882 timeouts; ledger ตรง 13/13. ไม่ผ่าน sustained และไม่ถือเป็น rematch proof.
- **เริ่มแก้ขนาดข้อความแล้ว:** แล็บ rules จริงแบบ deterministic 250 ห้อง/5 กระดาน (ไม่มี WebSocket หรือ DB) พบ full snapshot เกินเพดาน 4 KiB **11,431/19,845** ตา เพราะส่งประวัติเดิมซ้ำ. ทดลองเก็บกระดานจากสถานะก่อนหน้าและส่งเฉพาะเหตุการณ์ที่เพิ่มเข้ามา: คืนสถานะตรง **19,845/19,845**, ไม่มี delta เกินเพดาน, รวม 99.13 → 18.60 MB (−81.2%), ใหญ่สุด 1,088 B รวม envelope. ปฏิเสธการประกอบจากประวัติที่ยาวไม่ตรง. ยังไม่ผูก codec กับเกมจริง และผลนี้ไม่พิสูจน์สาเหตุแรกของความผิดพลาด 5K; ชี้ข้อจำกัดของ full snapshots ในการเล่นยาว.
- **งานถัดไป:** ผูก delta กับ room/owner/epoch/revision ที่ตรวจแล้ว, เก็บ DB fallback เมื่อขาด baseline และตรวจ stale ready ในรอบ 5K. วัดเวลา proof ที่ process ให้/ตรวจตอนรับคำสั่งแยกจากการ commit; คง DB ตรวจ actor/generation/lease ก่อนเขียนคะแนน. ทดสอบ 5K churn/SLO ก่อนเปิด fixture 10K ที่เตรียมโค้ดไว้แล้ว. ยังไม่รัน 10K sockets.

## ผลต่องบและขอบเขต

1K B ในแล็บใช้ PG ขาลงเฉลี่ย ~296 kB/s ที่ cadence นี้. ถ้ารักษาอัตรานี้ต่อเนื่อง 30 วัน ตัวเลขเทียบเคียงเป็น ~768 GB; 5 GB เทียบเท่าประมาณ 4.7 ชั่วโมงที่โหลดนี้เท่านั้น. เป็นการเทียบเลขเพื่อชี้ระยะห่าง **ไม่ใช่** ค่า usage ที่ Supabase คิดจริง, ไม่ใช่การคาดการณ์ปริมาณผู้เล่นรายเดือนหรือบิล. เป้าหมาย 350 บาท/เดือนยังไม่มีหลักฐานรองรับ. ต้นทุนเพิ่ม **$0**; ไม่แตะ Supabase/Railway/Production/UI v12/เงินจริง ไม่เปลี่ยนแผน. 1K บน Railway ยังคง [HOLD](RAILWAY_1K_QUOTA_HOLD_TH.md).

P0–P6 (โค้ด/ทดสอบ/พร้อมจริง): P0 **100/100/n/a**, P1 **90/95/80**, P2 **90/98/65**, P3 **88/98/46**, P4 **76/95/77**, P5 **99/99/30**, P6 **0/0/0**; รวม **79.20/87.35/55.37%** คงเดิม. ผลแล็บไม่เพิ่มความพร้อมเปิดจริง.

[โค้ดจำลอง transport](operator/peer-push-egress/ipc-bus.cjs) · [แพตช์ profile แบบออฟไลน์](operator/peer-push-egress/apply-peer.py) · [ผลและทรัพยากร](operator/peer-push-egress/results.json).

## วิธีรันแล็บซ้ำ

ใช้สำเนา profile ที่ประกอบและ dedup แล้วตาม [checkpoint RAM](RAM_SNAPSHOT_SCALE_TH.md), ไม่ต้องเข้าถึง Railway/Supabase. แปลงด้วย `apply-peer.py <profile/runtime>`; ใช้ PostgreSQL 17 และ Node 24 + pg/ws รุ่นเดิม. `run.sh` สร้าง cluster SCRAM ที่ loopback, ใช้พอร์ตแยก, สร้าง roster จำลอง และล้างฐานเมื่อจบ. ตั้ง `LUCKY_LOCAL_RUNTIME`, `LUCKY_LOCAL_CATALOG`, `LUCKY_LOCAL_CELLS=1` และ `LUCKY_LOCAL_FIRST_PORT` ที่ว่าง. รอบ A/B ใช้ `LUCKY_LOCAL_PEER_PUSH=0/1` และ `LUCKY_LOCAL_STEADY_SECONDS=45`; drop-all เพิ่ม `LUCKY_LOCAL_PEER_BLACKHOLE=1 LUCKY_LOCAL_RAMP_MAX=100 LUCKY_LOCAL_STEADY_SECONDS=15`. ใช้ runner แยก `failover/ramp.cjs` กับ preload ของ 1K ในรอบ fault (`LUCKY_LOCAL_PEER_DROP=5`). สำหรับ 5K ใช้ `scale5.py` เดิมสร้าง profile จาก candidate แล้วใช้ runner/preload ใน `scale5/` และ scope ของ 5K, ไม่อนุญาตนำ profile นี้ไป deploy.
