# P5: แยกเวลารอ connection ของคำสั่งเข้าห้อง

Checkpoint นี้วัดบน PostgreSQL 17.12 และ WebSocket loopback เท่านั้น ใช้ผู้เล่นจำลอง, 2 connections ต่อ listener / 10 รวม, lookup deadline 1,200ms, statement deadline 1,500ms, 2.8 วินาทีต่อคำสั่ง และ cutoff 98% เดิม. ไม่แตะ Production, UI v12, Supabase หรือเงินจริง.

- รอบแรกยืนยัน ramp 4,000/1,000 ห้อง. ระหว่างเพิ่มถึง 5,000 มี join timeout **3 ครั้ง** ในช่วงค้นหาห้องเดิมของ verified UID (`resumable_uid / ROSTER_DEADLINE`). นี่คือ deadline ของ lookup ที่ครอบการรอ batch, รอ pool และ query รวมกัน ไม่ใช่หลักฐานว่า SQL เริ่มรันแล้วหรือ connection ถูก lock. ตัวจับเวลาภายใน pool ไม่ timeout ก่อน จึงไม่มีข้อมูลผู้ถือ connection ในรอบนี้.
- เพิ่มการบันทึกเมื่อ **deadline ภายนอก** หมดก่อนด้วย แยกยังรอจัด batch กับส่ง batch เข้า pool แล้ว; บันทึกคิว, เวลาก่อน checkout, เวลา checkout, อายุ connection ที่ถูกถือและชนิดงานของทั้งสองช่อง รวมงานเสร็จล่าสุด 12 รายการ. จำกัด 4 ตัวอย่างต่อ worker. ไม่บันทึก SQL, UID หรือค่าเครือข่ายส่วนตัว. Unit 3/3 สำหรับคิวเดิม และ 1/1 สำหรับแยก deadline สองตำแหน่ง.
- รอบที่เปิดตัววัดทั้งสองตำแหน่ง **ผ่าน 5K / 250 ตา/วินาที / 45s**: ทุกที่นั่งรับครบ 11,250 ตา, 11,095 (98.62%) ทัน cutoff, p95/p99/สูงสุด 780/1,042/1,491ms, 17,024 receipts = revisions = counter, Lucky Box 22/22 ตรง, ไม่มี client/checkout error และล้างครบ. Timeout ไม่เกิดซ้ำ จึงไม่มีตัวอย่างผู้ถือ connection ใน workload จริง และไม่อ้างว่าแก้ latency หรือยืนยัน 10K แล้ว. ตัววัดผ่านการบังคับ deadline ใน unit test เท่านั้น.
- ตรวจผลสามรอบ 5K ที่ผ่านก่อนหน้า: แถว feed สถานะเดิมคิดเป็น **71.3–72.6% ของข้อมูล PostgreSQL ขาลง**. เป็นเป้าลด bytes ได้ แต่ยังไม่พิสูจน์ว่า feed ถือ connection ตอน timeout; อย่าแก้ cadence หรือสิทธิ์ก่อนแยกเวลารอและอายุของผู้ถือ connection ในช่วง ramp.

งานถัดไปคือใช้ตัววัดนี้ที่ ramp จริงที่ timeout ไม่ใช่ซ้อม 5K ด้วยโค้ดเดิมเพื่อหาผลผ่านอีกครั้ง. หากรอ dispatch ให้ดูการจัดคิวและภาระ join; หาก pool ว่างแต่ checkout ช้าให้ตรวจ driver; หากอีกงานถือ connection นานค่อยตรวจ wait state ในฐานทดสอบ. ไม่มีการยืด deadline หรือ Deploy. ไม่ใช้โควตา Supabase, ค่าใช้จ่ายเพิ่ม **$0**; 10K และ 350 บาท/เดือนยังไม่ยืนยัน. เปอร์เซ็นต์ P0–P6 อยู่ใน [checkpoint หลัก](TAIL_LATENCY_TH.md) และความพร้อมเปิดจริงคง **55.37%**.

[ผลและข้อผิดพลาด](operator/tail-latency/checkout-results.json) · [ตัววัด pool](operator/tail-latency/hold-trace.py) · [ตัววัด outer deadline](operator/tail-latency/outer-hold-trace.py).
