# P5: ตัวคุมการทดสอบต่อเนื่องหยุด runner ได้จริงในเครื่อง

- เพิ่มตัวคุมแยกจาก traffic runner ใช้นาฬิกา monotonic และนับ durable receipts จาก PostgreSQL read-only ที่ผูก exact run ID ใน MVCC snapshot เดียว. เทียบผลรวม revision กับ receipts, ตรวจ counter ลดลง, ข้อมูลช้าหรือขาด, reconnect เกินขอบเขต และเกมไม่เดินต่อแม้ socket ยังตอบ. จำนวนห้องจากสองแหล่งอาจต่างชั่วคราวเมื่อ rematch จึงต้องผิด 3 ตัวอย่างติดจึงหยุด; revision/receipt ใน snapshot เดียวไม่ตรงให้หยุดทันที.
- **Unit/process 5/5:** quiet, divergence, reconnect cap, query timeout, hard elapsed time, counter regression, scope binding. ส่ง SIGTERM และยืนยัน exit ได้จริง; child ทดสอบที่จงใจไม่รับ SIGTERM ถูกหยุดด้วย SIGKILL. ใช้ child process ของ fixture เท่านั้น.
- **Native PG17 1/1:** reader แยกเขียนไม่ได้, run อื่นถูกปฏิเสธ, rollback ไม่เพิ่ม counter. เมื่อ receipts หยุดที่ 1 และเมื่อจำลอง revision/receipt ไม่ตรง ระบบหยุด child ทั้งสองจริง. ตรวจ cleanup schemas/roles/sessions 0/0/0. [ผล JSON](supervisor-result.json). ไม่มีทดสอบโหลด 100 คนซ้ำ ค่าใช้จ่ายเพิ่ม $0.
- P0–P6 โค้ด/ทดสอบ/พร้อมเปิดจริง **100/100/n/a, 90/95/80, 90/98/65, 88/98/46, 76/95/77, 99/99/30, 0/0/0**, รวม **79.20/87.35/55.37**. ไม่เปลี่ยน UI v12, Railway, Supabase, Production หรือการรับเงินจริง. ผ่านเฉพาะ local supervisor ไม่ใช่ผล run 1h.
- ขั้นถัดไป: ผูก runner แบบต่อเนื่องกับ supervisor, วัด absolute cap จาก DB และทดสอบ provider-stop พร้อมหลักฐาน restart disabled ใน candidate แยก. ต้องทดสอบก่อนขออนุมัติวงเงินและเปิด Railway รอบ 1h; ไม่ถือว่าผ่าน sustained หรือ 10,000 คน.

ทำซ้ำ `node --test qa/p5-hosted-sustained-readiness/soak-supervisor.test.cjs`; native ใช้ `LUCKY_REHEARSAL_MODE=monitor bash qa/p5-hosted-sustained-readiness/rematch-native/test/run-local.sh` พร้อม `PGBIN` PG17 และ `NODE_PATH` dependencies ของ candidate เดิม.
