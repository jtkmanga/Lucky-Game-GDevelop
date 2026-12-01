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

เริ่มแก้โดยส่ง hint หลัง SQL ยืนยันรับคำสั่ง ให้ process เจ้าของห้องเริ่มอ่านคิวเร็วขึ้น. ไม่มีข้อมูลผู้เล่นหรือสิทธิ์ใน hint. ถ้า hint หายยังใช้ polling เดิม; คง FIFO, lease fences, PostgreSQL authoritative และ no replay ทุกกรณี. ผลเทียบอยู่ด้านล่าง.

## ทดลองแก้ และขยายจาก 5K

- **ส่ง hint ให้ owner ตื่นทันที:** unit ผ่าน แต่ทดลอง native ยังไม่ถึง 5K. จับข้อผิดพลาดตอน ramp ก่อนเริ่มวัด: PostgreSQL client pool **checkout เต็มเวลา 1,200 ms** ก่อน BEGIN (ไม่มี SQLSTATE). ไม่ใช้ variant นี้เป็นตัวแทนผลที่ผ่านและยังไม่อ้างว่า hint เองทำให้เกิด checkout error.
- **ลองขยายสู่ 10K ด้วย variant ควบคุมที่ผ่าน 5K:** เชื่อมต่อและยืนยันห้องครบล่าสุด **7,000 sockets / 1,750 ห้อง** ขณะ ramp. ระหว่างเพิ่มสู่ 8,000 พบ checkout **1,200 ms ก่อน BEGIN** อีกครั้ง จึงหยุดห้องตามกติกา. ไม่เคยวัดช่วง steady 10K; ไม่เท่ากับรับรอง 7K sustained. นี่จำแนกได้ชัดว่า failure สำหรับรอบนี้เกิดก่อนส่งคำสั่งธุรกรรมไป PostgreSQL ไม่ใช่ตอนประมวลผลกติกา Delta หรือ WebSocket.
- **แก้ตามจุดที่วัด:** สำรอง connection เลน gameplay ต่อ listener สำหรับคิว owner, pulse, ต่อ lease และธุรกรรม; อีกเลนให้ matchmaking / observer และคำสั่งรับเข้าคิว. ยังคงเพดาน **2 ต่อ listener / 10 รวม**, timeout checkout 1,200ms, statement 1,500ms, 2.8s end-to-end และ 98% cutoff เดิม. ไม่ซื้อเพิ่มหรือขยาย pool เพื่อให้ผลผ่าน. แยกเลนได้โดยไม่เปลี่ยน SQL สิทธิ์/กติกาคะแนนและไม่ใช้ hint แบบรอบที่ล้ม.

- **ทดสอบแยก connection:** native PostgreSQL แสดงว่าเลน gameplay ตอบใน 16ms แม้เลนงานเบื้องหลังถูกถือค้างอยู่และมี query รอ ใช้จริง 2 sessions. รอบ 5K split-pool ramp ครบ 5,000 และไม่พบ checkout error ในหน้าต่างวัด แต่ไม่ผ่าน steady: คำสั่งทอยถูกปฏิเสธ 2 ครั้ง; ข้อมูลที่อ่านทันทีหลังปฏิเสธพบ `pulse_ok=false` ทั้งสองครั้ง ขณะที่ epoch, revision, lease, deadline, actor และ seat ถูกต้องที่จุดอ่านกลับ. p95 คิวในกลุ่มที่วัดได้ 1,806.8ms จาก 97 sampled turns ไม่ใช่ p95 ที่ผ่านครบหน้าต่าง. ไม่เพิ่มอายุ proof หรือฝืนรับคำสั่ง.
- **แก้ต่อจุด pulse:** แยกการบันทึก owner pulse ออกจากการรอประมวลผล relay ทั้งชุด แต่ห้ามต่อ pulse เมื่อไม่เห็นความคืบหน้าล่าสุดเกิน 1,000ms, ไม่มีห้อง active, หรืออยู่ระหว่างปิดระบบ. ยังใช้ expiry 1,500ms เดิม โดยไม่เพิ่มสิทธิ์หรือเปลี่ยนการเช็ค actor/lease/เวลา.

- **ผล pulse ที่วัดจริง:** pulse + เลนคงที่ไม่ผ่าน ramp ระหว่าง 4K→5K ด้วยข้อผิดพลาด WebSocket แบบทั่วไป ยังไม่จำแนกเหตุในรอบนั้น. นำ pulse แยกกลับไปใช้ pool ร่วมแบบควบคุมแล้ว **ผ่าน 5K ที่โหลดเดิม**: 11,250/11,250 ตาถึงครบ, 11,204/11,250 (99.59%) ทัน cutoff, p95/p99 617/902ms, 29/29 awards ตรง ledger, 16,489 receipts=revisions=counter; 537 pulses ไม่เกิดข้อผิดพลาด, 0 client/checkout error, ปิดและล้างครบ. ความหน่วงไม่ดีกว่ารอบควบคุม 356ms จึงไม่สรุปว่า pulse เร่งเกม. PG ขาลง/ขึ้น 48.45/105.00 MB, peer 25.24 MB, WebSocket 96.14 MB.
- **ทดสอบจัดลำดับ checkout แบบแบ่งเวลา:** คง pool จริง 2 ต่อ listener แต่ให้เทิร์นที่รับเข้าระบบแล้วได้คิวก่อนเมื่อมีผู้รอ, ยอมงานเบื้องหลังหลังรับเทิร์นติดกันไม่เกิน 6 ลำดับ. ยังใช้ deadline 1,200ms เดิม; ถ้า driver คืน connection หลัง deadline ให้คืนโดยไม่ทำ query. Unit 3/3 ตรวจลำดับ, ไม่มี starvation ใน fixture, คิวมีเพดาน และไม่ทำ query หลัง timeout. แยกจาก variant จอง slot คงที่.

- **ผลคิวแบ่งเวลา 5K:** ผ่านเงื่อนไขเดิมที่ 250 opportunities/s และ 45s. ส่ง/เห็นครบทั้งสี่ 11,250/11,250, 11,158 (99.18%) ทัน cutoff, p95/p99/สูงสุด 656/852/1,162ms; 16,623 receipts=revisions=counter, 34/34 Lucky Box ตรง ledger. peak waiting ต่อ process 23–27, checkout expiry/overflow 0 ในทุก process, peak writer รวม 10. ยังช้ากว่ารอบควบคุมที่ 5K จึงเก็บเป็นตัวทดลองเพื่อป้องกัน starvation ระหว่าง ramp ไม่เรียกว่าแก้ p95 แล้ว. Trace ของ variant ยังชี้คิว turn เป็นคอขวด (p95 617ms) มากกว่า SQL commit (31.7ms).

- **รอบ retry 10K ด้วย priority:** ไม่ผ่านและไม่รักษา 5K ในรอบนี้; checkpoint สุดท้าย 4,000/1,000 ห้อง จากนั้นจับได้ชัดว่าคำสั่ง **join**, ไม่ใช่ commit เทิร์น, รอ connection เกิน 1,200ms (`POOL_CHECKOUT_DEADLINE`). ไม่ได้เพิ่ม pool หรือยืดเวลารอให้ผ่าน. การให้เกมเดินก่อนอย่างเดียวไม่ทำให้ matchmaking ขยายได้; ต้องลดจำนวนงานที่ join โยนเข้า connection pool โดยยังรักษาการตรวจห้องเดิม. ไม่มีผล steady 10K.

- **เริ่มแก้คิวเทิร์นโดยตรง:** ให้ owner ทำงานพร้อมกันได้ 2 ห้องอิสระผ่าน pool เดิม; ไม่มีสองเทิร์นคู่ขนานในห้องเดียว, ไม่ replay เมื่อ transaction ไม่ทราบผล. Unit 2/2 และ native 1K/250 ห้อง/45s ที่ 100 opportunities/s ผ่าน: 4,500/4,500 ตาถึงครบ, 4,495/4,500 (99.89%) ทัน cutoff, trace คิว p95 117.5ms, 4,775 receipts=revisions=counter, 23/23 awards, ล้างครบ. ใช้เทียบความถูกต้องของ variant ใหม่ ไม่เทียบ p95 ของ 1K นี้กับ 5K โดยตรง.
- **ลดงาน join เข้าคิว:** รวมการค้นหาห้องเดิมของ verified UID แบบ read-only ไม่เกิน 32 ต่อ SQL เดียว, ยังใช้ predicate/status/ลำดับเดิม. ไม่มีห้องก็ต่อเมื่อ PostgreSQL ส่งผลชัดเจน; batch ที่ตอบไม่ครบหรือไม่สำเร็จห้ามถือว่าไม่มีห้อง. Unit 2/2, native PostgreSQL 4/4 (ห้องใหม่สุด, สมาชิกซ้ำ, ห้องจบ, และไม่พบ) ให้ผลตรง query เดิม โดย **4 queries → 1** ใน fixture. ยังไม่ตัดสินผลต่อผู้เล่น 10K จาก unit นี้.

- **ผลรวม variant ใหม่ที่ 5K:** รวม lookup แบบ batch กับเทิร์นคู่ขนานคนละห้องแล้วลอง ramp อีกครั้ง. ยืนยันพร้อมถึง 4,000; ระหว่างไป 5,000 ยังมี join checkout timeout 2 ครั้ง. ไม่เริ่มรอบ 10K ของ variant นี้ และยังไม่ระบุว่าช่วงย่อยใดของ join ทำให้ connection รอค้าง; lookup แบบ batch ลำพังไม่พอ. เริ่มแยก trace ย่อย `resumable_uid`, `ordering_profile` และ `durable_queue_register` แล้ว (compile ผ่าน, ยังไม่รันโหลดด้วย trace รอบใหม่นี้). รอบถัดไปเก็บผลที่จุดย่อยและลดงาน DB ตรงจุด ก่อนลอง 10K ใหม่. ทุกพอร์ตแล็บที่ใช้ใน checkpoint นี้ตรวจแล้วไม่ตอบหลังจบ.

ชุด **ก่อนแก้ยังผ่าน 5K ที่ 250/s** ตามเกณฑ์ด้านบน แต่ **500/s ที่ 5K, 10,000 คน steady, การเล่นต่อเนื่องยาว และ readiness จริงยังไม่ผ่าน**; ไม่ใช้ผลขึ้นถึง 7K แทนผล steady.

## งบจริงและขอบเขต

รอบ 5K ที่ผ่าน: **PostgreSQL → listener 48.71 MB**, listener → PostgreSQL **104.85 MB**, private peer JSON **25.78 MB**, และ WebSocket payload ไปผู้เล่น **95.66 MB** (ในนี้ roll-ready 8.11 MB); ประมาณ **1.53 MB ต่อ player-hour** ใน workload แล็บนี้. IPC และ WebSocket คนละช่องกับ Supabase egress; ไม่มี TLS, cloud RTT หรือใบแจ้งหนี้จริง. เป้าหมาย 350 บาท/เดือนยังไม่ยืนยัน. ใช้ทรัพยากรจำลองในเครื่อง **$0 เพิ่ม**, ไม่ใช้โควตา Supabase, ไม่แตะ UI v12/Production/เงินจริง และไม่ deploy. [Railway 1K ยัง HOLD](RAILWAY_1K_QUOTA_HOLD_TH.md).

P0–P6 (โค้ด/ทดสอบ/พร้อมจริง): P0 **100/100/n/a**, P1 **90/95/80**, P2 **90/98/65**, P3 **88/98/46**, P4 **76/95/77**, P5 **99/99/30**, P6 **0/0/0**; รวม **79.20/87.35/55.37%** เดิม. ผ่านเฉพาะ gate ในเครื่อง สภาพ cloud และเกมยาวยังต้องตรวจต่างหาก.

[หลักฐานดิบแบบรวม](operator/tail-latency/results.json) · [ตัววัดแบบแบ่งช่วง](operator/tail-latency/trace-meter.cjs).
