# P5: ลดการยึด connection ขณะลงทะเบียนคิวจับคู่

## หลักฐานก่อนแก้

นำตัววัดจาก [checkout checkpoint](JOIN_CHECKOUT_TH.md) ไปใช้กับ ramp โปรไฟล์ 10K ในเครื่องโดยไม่แก้เกณฑ์. รอบนี้ยืนยัน **3,000 sockets / 750 ห้อง** แล้วพบ `resumable_uid / ROSTER_DEADLINE` ระหว่างเพิ่มไป 4K ไม่ถึงช่วง steady. ที่ timeout 1,200.5ms, batch การค้นหาห้อง (1 UID) ยังรอ dispatch ใน pool มา **661.2ms** โดยสอง connection ถูกถือโดย **durable_queue_register** ทั้งคู่: เคยรอ dispatch 595.8 / 596.2ms, driver checkout 0.2 / 0.1ms, อายุที่ถือปัจจุบัน 69.0 / 68.6ms. งาน registration ก่อนหน้าบางชุดถือ 116–197ms. มี 2 เทิร์นและงานทั่วไป 8 รอ. การรอเริ่ม SQL ไม่ใช่ evidence ว่าการเปิด connection ช้า และไม่ได้จับ lock state สดในเหตุการณ์นี้.

ตรวจ source แล้ว registration ทีละ UID เดิมเริ่ม transaction และ **รอ advisory lock กลางขณะถือ connection**, ซึ่งใช้ร่วมกับการจับคู่และยกเลิก. นี่เป็นกลไกที่อธิบายแรงกดดันรอบที่จับได้ แต่ไม่อ้างว่าเป็นต้นเหตุของทุก failure ก่อนหน้า.

## การแก้และตรวจสิทธิ์

- รวม registration ต่อ worker ไม่เกิน 16 UID ต่อ transaction, เพดาน pending 64. ยึดลำดับภายในชุด, ไม่รวม intent ซ้ำของ UID เดียวในชุด, รักษา generation, FIFO เดิม, ศูนย์สิทธิ์ใหม่. Global advisory lock ยังเดิม แต่ใช้ **try-lock**; หากชนให้ defer กลับคิวที่มีอยู่โดยไม่เขียนอะไร ไม่ใช่ผลว่าเข้าคิวสำเร็จ. SQL ยังตรวจห้องที่กลับเข้าได้ **อีกครั้งภายใต้ lock** ก่อนลงทะเบียน และปฏิเสธสถานะหลายห้อง.
- ยกเลิก batch ค้นหาห้องแบบ read-only ที่ **สมาชิกทุกคนหมดเวลา** ก่อนเริ่ม SQL; ไม่ยกเลิก SQL ที่เริ่มแล้ว, ไม่ยกเลิกคำสั่งเขียน, ไม่เลื่อน deadline ของผู้เล่นที่ยังรอ. Unit 3/3: read ที่หมดอายุถูกถอดก่อน checkout, write ยังทำงาน, ผู้เล่นที่ deadline ต่างกันใน batch ยังได้ผลตาม UID ที่ตรวจแล้ว.
- Native PostgreSQL ด้วย fixture/ผู้เขียนเดิม: ถือ lock จาก session ทดสอบ, พบ defer ทั้ง 4 UID ใน 1 transaction และไม่มี waiting row; เมื่อปล่อย lock ลงทะเบียนทั้ง 4 ใน 1 transaction ตามลำดับ. ตรวจ replacement คงตำแหน่ง, expired กลับท้าย, cancel ด้วย generation เก่าถูกปฏิเสธ, และการกลับห้องเดิมไม่สร้าง waiting row ใหม่.

## ทดสอบรวมและแก้ query ค้นหาห้อง

หลังแก้ registration อย่างเดียว ramp ยังหยุดหลังยืนยัน 3,000 sockets. รอบนี้ตัววัดพบต่างจากรอบแรก: lookup batch 16 ได้ connection ทันที (0ms wait/checkout) และกำลังรัน ~925ms ตอน timeout; snapshot PostgreSQL ภายใน 6ms ยืนยัน backend `active` ~930ms ไม่มี wait event. ไม่มีคิวทั่วไป/เทิร์นรอที่ listener นั้น. จึงแก้ query ไม่ใช่เพิ่ม connection หรือเพิ่ม deadline.

ใต้ role/RLS ของ fixture จริง **1,100 ห้อง** ทดสอบใช้ materialized candidates ที่คัดทั้ง batch และเทียบสมาชิก verified UID อีกครั้ง. ผล exact ตาม query เดิม 48/48 (16 แบบผสม และ 32 ที่ไม่พบห้อง). PostgreSQL เลือกอ่านตาราง **ครั้งเดียว** เทียบ 16/32 รอบ, shared buffer hits ลดจาก 71,136/142,272 เป็น 4,446. EXPLAIN ANALYZE ในตัวอย่างนั้น: ผสม **167.2 → 16.8ms**, ไม่พบทั้งหมด **308.1 → 26.4ms**. เป็นตัวอย่าง native query ไม่ใช่ p95/sustained หรือการรับรอง GIN: planner ใช้ sequential scan ภายใต้ RLS แม้มี GIN. ไม่ข้าม status/สิทธิ์/สมาชิก และไม่ถือ failure เป็น “ไม่พบห้อง”.

### รุ่นรวมที่ 5K

**ผ่าน 5,000 sockets / 1,250 ห้อง / 45s / 250 opportunities/s**: ส่ง 11,245 ตาและถึงครบสี่ที่นั่งทุกตาที่ส่ง, 11,233/11,250 (99.85%) ทัน cutoff, 12 ผลหลัง cutoff และ 5 ข้ามเพราะยังไม่พร้อม. p95/p99/สูงสุด **210/386/1,014ms** เทียบรอบอ้างอิง 5K ที่ p95 356ms; เป็นคนละรอบและหลายการเปลี่ยนแปลง จึงไม่แยกผลของแต่ละ patch. Trace คิว p95 170.1ms, ธุรกรรม 22.7ms. เปรียบเทียบ 15,832 receipts=revisions=counter, 27/27 Lucky Box, 0 error, ล้างครบ. ตลอดรอบมี applied registration 5,000, defer 14,458 intents รวม retry, และ 3,891 batches/attempts; ไม่สับสน defer กับเวลารอ DB หรือผล admit.

ช่วงวัด PG ขาลง/ขึ้น **50.42/106.20 MB**, peer IPC **9.78 MB** และ WebSocket ไปผู้เล่น **93.88 MB** (~1.50 MB ต่อ player-hour ตาม workload แล็บ). ตัวเลขไม่ใช่ billing. 
### Ramp 10K

รุ่นที่ผ่าน 5K ขยายขึ้นและยืนยันได้ **9,000 sockets / 2,250 ห้อง** จากนั้นหยุดก่อนครบ 10,000 ที่ `unexpected socket close`, ไม่พบ checkout หรือ WS action error ในรายงานรอบนั้น. ยังไม่เก็บ close code ใน runner รุ่นนั้น จึงไม่สมมติว่าปิดเพราะ heartbeat, DB หรือข้อจำกัดระบบ. ไม่มี steady 10K จากรอบนี้.

เริ่มทดสอบการลด scan **ภายใน** registration lock ต่อ: native 1,100 ห้อง, 16 registrations ต่อชุด, จาก **188.5 → 30.9ms** เวลา batch end-to-end ใน fixture, FIFO/generation ตรง 32/32. ยังคง try-lock ขอบเขตเดิม. นำ query นี้ไปรอบ ramp 10K ถัดไปภายใต้เกณฑ์เดิม และเพิ่มบันทึก close code/ประเภท reason/จำนวนที่ยังเปิด/child exit; ไม่ข้ามหรือซ่อน disconnect.

### รุ่น single-scan ทั้งสองจุด: ผ่าน 10K ในแล็บ

**10,000 WebSocket / 2,500 ห้อง / 50s / 250 opportunities/s** หลัง warmup แยก (2,192 ตาที่ส่งก่อนช่วงวัด). ส่ง **12,498** ตาและทั้งสี่ที่นั่งรับครบทุกตาที่ส่ง. **12,458/12,500 (99.66%)** ทัน cutoff; 40 หลัง cutoff และ 2 ข้ามเพราะยังไม่พร้อม. p95/p99/สูงสุด **534/755/1,175ms**, ไม่มี unexpected close, client/checkout error, pool deadline/overflow หรือผลเกิน 2.8s. Peak 10 writers; ยืนยัน **31,532 receipts=revisions=counter**, 7/7 Lucky Box ตรง ledger, ไม่มี missing/extra. ตลอดรอบ applied 10,000, deferred intents 27,324 และ registration batches/attempts 7,753. Listener ทั้งห้าปิดและล้างครบ.

นี่เป็น **capacity gate ระยะสั้นในเครื่อง** ไม่ใช่โหลดผู้เล่นจริงหรือรับรอง 24h. 250 คือผลรวมทุกห้อง (ที่ 10K โอกาสประมาณทุก 10 วินาทีต่อห้อง), จึงไม่ใช่หลักฐานว่ารองรับ 500 ตา/วินาทีหรือ workload สูงสุด. การเพิ่มกลุ่มสุดท้าย 1,000 สายมี join→สถานะเกม p95 5.73s. ช่วงวัดไม่มีหลักฐาน rematch ตามธรรมชาติ ให้คง gate เกมยาวแยก.

**เริ่มวัดต้นทุนต่อ player-hour แล้ว:** [ข้อมูลจากรอบจริง](operator/tail-latency/capacity-inputs.json): WebSocket payload **125.20 MB**, PG ขาลง **82.33 MB** / ขาขึ้น **141.71 MB**, peer JSON **11.03 MB**; คิดต่อ player-hour ใน workload นี้ประมาณ 0.90/0.59/1.02/0.079 MB ตามลำดับ. Listener ใช้ CPU เฉลี่ย ~0.96 local cores (รวมทั้ง 5 process, ไม่รวม PostgreSQL) และ RSS ท้ายรอบ ~1.26 GB. ไม่รวม idle, DB CPU, TLS/forwarding, ค่าโฮสต์ หรือช่วงพีค จึงไม่คูณเป็นบิล 350 บาท. ตัวคุม fixture 200,000 receipts ต่ำกว่าขั้นต่ำ **900,000** สำหรับ 1h ที่ 250/s (ก่อน ramp/timeout); ต้องวางกรอบ soak แยกก่อนรันจริง ไม่ขยายขอบเขตเดิมย้อนหลัง.

## ขอบเขต / ความพร้อม

PostgreSQL 17.12 และ WebSocket loopback, 5 listeners, ไม่เกิน **2 connections ต่อ listener / 10 รวม**, deadline 1,200ms, per-turn 2.8s และ cutoff 98% เหมือนเดิม; ไม่เพิ่ม connections หรือยืดการทดสอบเพื่อให้ผลผ่าน. ตัววัด first-failure เก็บชนิดงาน/เวลาไม่เก็บ SQL หรือ UID. ไม่แตะ UI v12, Production, Supabase, การรับเงินจริงหรือแพ็กเกจ. ค่าใช้จ่ายเพิ่ม **$0**. เป้าหมาย **350 บาท/เดือน** ต้องใช้ข้อมูลโฮสต์จริง จึงยังไม่รับรอง.

P0–P6 (โค้ด/ทดสอบ/พร้อมจริง): P0 **100/100/n/a**, P1 **90/95/80**, P2 **90/98/65**, P3 **88/98/46**, P4 **76/95/77**, P5 **99/99/30**, P6 **0/0/0**; รวม **79.20/87.35/55.37%** คงเดิม. [Railway 1K ยัง HOLD](RAILWAY_1K_QUOTA_HOLD_TH.md).

[ผลรวม](operator/tail-latency/queue-registration-results.json) · [แพตช์ลงทะเบียนแบบ batch](operator/tail-latency/batch-register.py) · [native regression](operator/tail-latency/register-native/ramp.cjs).
