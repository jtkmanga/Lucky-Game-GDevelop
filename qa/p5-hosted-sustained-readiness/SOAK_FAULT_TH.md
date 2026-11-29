# P5: ต่อ Free4 กลับเข้าห้องและข้ามตาเข้ากับ soak 100/25

Candidate [`feb4c891`](https://github.com/jtkmanga/Lucky-Game-GDevelop/commit/feb4c891de4449dcec085d800d028f33b7a8c2a9), `/private-sgsoak-dist`, tree `c9f714584d5ba16f08e739c8b0e3fd04411aae4a`. ใช้ผล short hosted ที่มีอยู่ ไม่เปิด Railway หรือทดสอบงานที่ผ่านซ้ำ.

- เพิ่ม scope ticket แยก fresh join/resume, ผูก synthetic UID + exact room + listener + expiry. runner ปิด socket เก่าก่อนเปิดใหม่ **บน listener เดิม** เพื่อไม่เกิน 50 สายต่อฝั่ง. เมื่อกลับเข้าแล้วตรวจ seat/revision/board/deadline ตรงก่อนจงใจงดทอยหนึ่งตา; รอ 20s จริงตามกติกา และเทียบผู้เล่น/คะแนนไม่เปลี่ยนและหมุนคนถัดไป. SQL อนุญาตเฉพาะ timeout ไม่มีลูกเต๋าและไม่มีรางวัล.
- Native 1/1 ด้วย Node สอง process และ PostgreSQL17, **100 ผู้เล่น / 25 ห้อง / 32s**: 146/146 rolls, 1 resume, 1 timeout ที่ persist, 147 total receipts, 0 score/คิว relay ค้าง. 17 coverage samples, ต่ำสุด 99 sockets ตรงกับ 1 planned reconnect; เมื่อแยกช่วงที่ตั้งใจปิดสาย ระบบคง 100. ไม่ได้ยืนยัน resume ข้าม listener ใน draft นี้; หลักฐานก่อนหน้าจาก 100 local soak แยกกัน.
- หน่วงในเครื่อง: resume 17ms, timeout state มาถึงล่าสุด 125ms หลัง deadline, roll p95/p99 เป็นขอบบนของ bucket 400/400ms, max 316ms. เป็นหลักฐาน local, ไม่ใช่ผล 1h/Singapore หรือ 10K. Ticket contract 1/1. [หลักฐาน JSON](soak-fault-result.json)
- เพิ่ม **$0**, ล้าง schemas/roles/sessions 0/0/0, ไม่เปลี่ยน UI v12, Production หรือรับเงินจริง.
- P0–P6 โค้ด/ทดสอบ/พร้อมเปิดจริง **100/100/n/a, 90/95/80, 90/98/65, 88/98/46, 76/95/77, 99/99/30, 0/0/0** รวม **79.20/87.35/55.37**. ก่อนขอ Deploy 1h ต้องเชื่อม external watchdog และ scoped PG room-health readback ให้หยุดได้เมื่อ runner/Supabase telemetry ขาด; ยังไม่มีสิทธิ์ใช้เงินรอบใหม่.

ทำซ้ำ: `LUCKY_REHEARSAL_MODE=faults bash qa/p5-private-sgsoak/test/run.sh` พร้อม native PG17 และ dependency ที่ตรึง.
