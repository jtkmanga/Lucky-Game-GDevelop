# P5: role แยกและ marker สำหรับ Free4 private 20/5

**ผ่าน 3/3 บน PostgreSQL 17.12 ในเครื่อง**. ต่างจาก projection ก่อนที่ writer สืบทอด runtime role: รอบนี้ direct grants ให้ login ที่ชื่อผูกกับ run UUID, NOINHERIT/ไม่มี role membership/BYPASSRLS. ใช้ native game runtime และ namespace แยกเดิม (ตรึงฐาน ac871876) ใน disposable cluster กับ Auth จำลอง. ไม่เปลี่ยน source main หรือ hosted config.

- ตรวจจาก **connection ของ writer ที่ล็อกอินใหม่** ว่า current_user/session_user ตรงกัน, role ไม่มี parent, marker ผูก run/ref/role/roster digest/20/5 และ expiry เท่ากับ VALID UNTIL ใน PostgreSQL. marker อ่านได้แต่แก้ไม่ได้; อ่าน roster ตรง ๆ และ schema เกม/Auth เดิมไม่ได้. เริ่มเปิด worker หลัง readback ตรง. เจอ precision mismatch ครั้งแรกระหว่าง DB microsecond กับ JS millisecond และแก้ให้ marker/cap ใช้มิลลิวินาทีตรงกัน ไม่ลด assertion.
- เล่นจริงในเครื่อง **20 สาย / 5 ห้อง / 20 receipts / 80 states** ต่อรอบ. Join ถึงทุกที่นั่ง **510–519ms**; roll p95 **254–255ms** (n=20 ตาห้อง/รอบ, max 349ms); ไม่ใช่ WAN หรือ managed. Lock คิวเดิมถูกถืออยู่ขณะเล่นและ sentinel เดิมไม่ถูกแก้.
- หลังจุดหยุดรับ ปิดทุก socket **5–7ms**; ฐานปฏิเสธ INSERT ใหม่ทั้ง drain และ expiry. **Fresh SCRAM login หลัง expiry ปฏิเสธ 28P01 ก่อนตั้ง NOLOGIN** จึงแยกหลักฐาน expiry จาก manual revoke. Existing connection ต้องอาศัย fence/retirement แยก; ไม่ถือว่า expiry ตัดทุก session เอง. คืน scoped rows/marker/sessions ค้าง 0, sentinel อยู่, cluster ถูกถอดครบ. ไม่รันทดสอบ dashboard/API smoke หรือกรณี frozen worker ที่ผ่านแล้วซ้ำ.
- นี่คือการรันบน native scratch cluster ไม่ใช่ Supavisor หรือ managed DDL. ค่าที่ผ่านยังไม่ยืนยัน managed role timer/default, CA/TLS, Session Pooler startup, pooler credential cache, exact Data API schema exposure, provider readback, scope watchdog, หรือ audit GRANT/RLS ของ candidate ที่ deploy จริง. ห้าม apply script นี้กับ hosted.

ทำซ้ำ: เตรียม disposable checkout ตามชุด private projection, รัน namespace-rehearsal.py แล้วรัน standalone-writer-rehearsal.py /path/to/disposable-checkout --disposable-loopback. ใช้ PGBIN/Node deps เดิมและ LUCKY_QA_QUEUE_CASE=multi-cutoff LUCKY_QA_RX_MS=3 bash qa/p5-queue-int-d15/run-local.sh. [ผลแยกรอบ](./STANDALONE_WRITER_RESULTS.json)

## งบและขั้นต่อไป

ไม่มีค่าใช้จ่ายใหม่ **$0** / ไม่มี managed changes / P0–P6 รวม **79.20 / 87.35 / 55.37** คงเดิม. ปรับฐานประมาณการก่อนเสนอ: อัตรา VM ที่แสดงในบัญชีรอบก่อน **$0.001157 ต่อ vCPU-minute และ GB-minute** ทำให้ 3 เครื่อง × (1 vCPU+0.5GB) × 30 นาที ≈ **$0.1562 compute**, +0.1 GB outbound ≈ **$0.1612**. ใช้เป็นกรณีเผื่อแทนตัวเลข compute รายเดือน $0.061 ที่บันทึกก่อนหน้า ไม่ใช่ตัวเลขบิลหรือ hard cap และไม่รวม build/บัญชีล่าสุด/ค่าใช้จ่ายอื่น. ยังไม่ขออนุมัติจากการจำลองเท่านั้น.

NEXT: ผูก role/marker สดและ readback ทั้งหมดเข้ากับ entrypoint ของ private game+runner, สร้าง managed DDL/rollback ที่จำกัดชื่อและตรวจ ACL/RLS/expiry ได้ แล้วจึงขออนุมัติรอบ 20/5 ที่แยกขอบเขตใหม่. ยังไม่เพิ่มทรัพยากร/เปิด public/แตะ Production หรือเงินจริง.
