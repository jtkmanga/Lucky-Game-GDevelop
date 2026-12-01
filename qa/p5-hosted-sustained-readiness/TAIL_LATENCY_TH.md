# P5: แยกเวลารอคิวจาก PostgreSQL, IPC และ WebSocket ที่ 5,000 คน

## ผลที่ยืนยันได้

**ผ่าน local gate ที่ 5,000 WebSocket / 1,250 Free4 ห้อง / 45 วินาที / 250 opportunities ต่อวินาที** หลัง warmup แยก (ส่ง 1,111). เกณฑ์เดิมไม่เปลี่ยน: รอผลครบสี่ที่นั่งไม่เกิน 2.8 วินาทีต่อคำสั่ง, อย่างน้อย 98% ให้ทัน cutoff, ไม่มี client หรือ pool error. ส่ง **11,250/11,250** ครบสี่ที่นั่ง, **11,229 (99.81%)** ทัน cutoff; 21 ส่งผลหลัง cutoff แต่ยังอยู่ในเกณฑ์ต่อคำสั่ง. p95/p99/สูงสุดทุกตัวอย่าง **356/530/952 ms**. PostgreSQL ตรวจ **16,327 receipts = revisions = counter**, รวม warmup และ timeout; Lucky Box **23/23** ตรง ledger ทุกฟิลด์, ไม่มี missing/extra, ไม่มี rematch ในหน้าต่างสั้นนี้. ปิด listeners/ล้าง cluster ครบ.

| ช่วงจากการ trace | p95 | p99 |
|---|---:|---:|
| SQL ตรวจสิทธิ์และรับคำสั่งลงคิว | 8.7 ms | 19.3 ms |
| แถวอยู่ในคิว จน process เจ้าของห้องเริ่มเทิร์น | **299.4 ms** | **536.4 ms** |
| คำนวณกติกาก่อนส่งเข้า PostgreSQL | 0.3 ms | 1.1 ms |
| ธุรกรรมเทิร์น PostgreSQL รวมรอ connection จนยืนยัน COMMIT | 20.5 ms | 46.5 ms |
| COMMIT ถึงส่ง Delta ออกจากเจ้าของ | 0.5 ms | 2.1 ms |
| IPC ในเครื่อง ถึงผู้รับเริ่มตรวจ Delta | 14.0 ms | 41.5 ms |
| ประกอบ Delta/เตรียมส่ง WebSocket ที่ผู้รับ | 0.2 ms | 0.8 ms |
| ส่งเข้า WebSocket ถึงตัวทดสอบรับเฟรม (รวม serialize และ runner) | 17.4 ms | 67.1 ms |

จับเวลาตัวอย่างตาม room/revision และ seat เก็บ 722 sampled turns กับ 2,888 seat deliveries, trace ไม่ทิ้งตัวอย่างและไม่ส่ง trace metadata ให้ client. ทุก process บนเครื่องเดียว จึงเทียบนาฬิกาได้; p95 แต่ละช่วงไม่ควรนำมาบวกกัน. แบบนี้บอก **คิวสั่งงานเป็นคอขวดหลักในรอบที่วัด** ไม่ใช่หลักฐานสรุปต้นเหตุของทุก failure ก่อนหน้า โดยเฉพาะรอบ 500/s ที่ยังไม่ผ่าน.

เริ่มแก้โดยส่ง hint หลัง SQL ยืนยันรับคำสั่ง ให้ process เจ้าของห้องเริ่มอ่านคิวเร็วขึ้น. ไม่มีข้อมูลผู้เล่นหรือสิทธิ์ใน hint. ถ้า hint หายยังใช้ polling เดิม; คง FIFO, lease fences, PostgreSQL authoritative และ no replay ทุกกรณี. ยังต้องเทียบประสิทธิภาพจริงกับรอบควบคุมเดิม.

กำลังเทียบ hint และเปิดการทดสอบ 10K แบบวัดเบื้องต้นเฉพาะหลังผ่านขั้นทดสอบ 5K ในเครื่อง. ณ checkpoint นี้ยังไม่มีผล 10K.

## งบจริงและขอบเขต

รอบ 5K ที่ผ่าน: **PostgreSQL → listener 48.71 MB**, listener → PostgreSQL **104.85 MB**, private peer JSON **25.78 MB**, และ WebSocket payload ไปผู้เล่น **95.66 MB** (ในนี้ roll-ready 8.11 MB); ประมาณ **1.53 MB ต่อ player-hour** ใน workload แล็บนี้. IPC และ WebSocket คนละช่องกับ Supabase egress; ไม่มี TLS, cloud RTT หรือใบแจ้งหนี้จริง. เป้าหมาย 350 บาท/เดือนยังไม่ยืนยัน. ใช้ทรัพยากรจำลองในเครื่อง **$0 เพิ่ม**, ไม่ใช้โควตา Supabase, ไม่แตะ UI v12/Production/เงินจริง และไม่ deploy. [Railway 1K ยัง HOLD](RAILWAY_1K_QUOTA_HOLD_TH.md).

P0–P6 (โค้ด/ทดสอบ/พร้อมจริง): P0 **100/100/n/a**, P1 **90/95/80**, P2 **90/98/65**, P3 **88/98/46**, P4 **76/95/77**, P5 **99/99/30**, P6 **0/0/0**; รวม **79.20/87.35/55.37%** เดิม. ผ่านเฉพาะ gate ในเครื่อง สภาพ cloud และเกมยาวยังต้องตรวจต่างหาก.

[หลักฐานดิบแบบรวม](operator/tail-latency/results.json) · [ตัววัดแบบแบ่งช่วง](operator/tail-latency/trace-meter.cjs).
