# P5: ตรวจห้องที่ค้างแม้ห้องอื่นยังเล่น และวัดผลให้ครบทุกช่วง

ใช้หลักฐาน [Railway 100/25 ระยะสั้น](../p5-hosted-100-readiness/HOSTED_PASS_TH.md) กับ [Railway จบเกมและ rematch](NATURAL_HOSTED_PASS_TH.md) ทำต่อโดยไม่รันทดสอบ hosted ซ้ำ. พบว่าตัวจับเวลาเดิมดู receipts รวม ถ้า 24 ห้องยังเขียนได้อาจพลาดห้องที่ 25 ที่ค้าง.

- ใช้ DB clock ในการอ่าน scope เดิมแบบ snapshot เดียว: จำนวน playable/forming rooms, จำนวนห้องเลย deadline เกิน 2.5 s และค่าสูงสุด. ไม่คิดห้องที่ยังตั้งห้อง (deadline null) หรือจบแล้ว. โหมด soak ที่ตั้ง `requireRoomHealth:true` หยุดเมื่อพบ overdue 3 ตัวอย่างติด แม้ receipts รวมเพิ่ม; transient หนึ่งตัวอย่างไม่ถือว่าห้องค้างต่อเนื่อง.
- Supervisor tests 7/7 (เพิ่ม 2 กรณี) และ PG17 fixture 1/1: ฐานจริงยืนยัน 1 ห้อง overdue, 1 forming และไม่นับห้องจบ; ผลกลับศูนย์เมื่อ deadline ในอนาคต; ล้าง schemas/roles/sessions 0/0/0. ค่า 2.5s/3 ตัวอย่างเป็นเกณฑ์ QA ไม่ใช่ SLA.
- Coverage tests 2/2: รายงาน 12 ช่วง × 5 นาทีแยก scheduled/completed/failed/in-flight ตามเวลาเริ่มงาน, ปริมาณตัวอย่างและจำนวน socket/ห้องต่ำสุด รวมช่วง reconnect ที่วางแผนไว้แยกชัดเจน. ไม่ให้ latency ของตาที่สำเร็จกลบตาที่หายหรือช่วงไม่มีตัวอย่าง. ยังไม่ต่อกับ 1h runner ที่ deploy ได้.
- เพิ่ม **$0** ไม่เปิด Railway หรือแก้บริการ/Production/UI v12/เงินจริง. P0–P6 โค้ด/ทดสอบ/พร้อมเปิดจริง **100/100/n/a, 90/95/80, 90/98/65, 88/98/46, 76/95/77, 99/99/30, 0/0/0** รวม **79.20/87.35/55.37**. ยังไม่มีผล 1h/10,000 คน. [ข้อมูลทดสอบ](room-health-result.json)
- ถัดไปต่อ scheduler ของ runner 100/25 ให้ใช้ coverage และ PG readback ชุดนี้ร่วมกับแพ็กเกจนาน 1h; ไม่ใช้ short pilot เป็นหลักฐาน sustained.
