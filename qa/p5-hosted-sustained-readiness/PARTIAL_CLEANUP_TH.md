# P5: cleanup ระหว่างเปิดไม่ครบและเมื่อ provider ตอบไม่ชัดเจน

เพิ่ม [ตัวประสานงาน cleanup](soak-reconcile.cjs) แยกจาก policy เดิมที่เริ่มได้เมื่อ deployment ครบ 3 ตัว. รุ่นนี้อ่าน journal ที่บันทึก project, environment, exact SHA, service IDs และ deployment IDs ที่ผ่านการยืนยันแล้ว; รอบที่เริ่มได้แค่บางตัวจึงยังปิดตัวที่ระบุแน่นอนได้. ไม่จดทะเบียน deployment จากชื่ออย่างเดียว. ไม่มี API client/โทเคนรวมอยู่ในไฟล์.

ทดสอบ async แบบจำลอง **6/6**:
1. ยกเลิก build ตัวหนึ่งและหยุดตัวที่รันแล้ว แม้ runner ยังไม่ถูกสร้าง
2. เมื่อคำสั่งมีผลแต่ ACK หาย อ่านสถานะใหม่จนยืนยันได้โดยไม่ส่งคำสั่งซ้ำ
3. ผลอ่านผิดพลาดคั่นกลางรีเซ็ตการนับ ต้องมีผลยืนยันสองครั้งติดจึงปิดงาน
4. ปฏิเสธ environment ที่ผิดและไม่สั่งหยุด deployment ที่ไม่อยู่ใน journal
5. หมดเวลาขณะอ่านได้เพียง REMOVING หรือยังมี source เปิดอยู่ ต้องรายงาน CLEANUP_UNCONFIRMED
6. รายการ deployment เดิมหายจาก list เฉย ๆ ไม่ถือว่า REMOVED

ประมวลผล suite รวมประมาณ 232 ms บนเครื่อง (ไม่ใช่ Railway latency); ค่าใช้จ่ายเพิ่ม **$0**. ไม่ Deploy, ไม่แตะ Production, Supabase, UI v12 หรือเงินจริง. ยังไม่ได้ต่อ live provider adapter: ผลสถานะ/รายการต้องมาจากการอ่าน API ที่ยืนยัน scope และความครบถ้วน รวมทั้งตรวจว่า source ปิดจริงก่อนใช้ empty slot เป็นหลักฐาน. ก่อนหน้านี้พิสูจน์ API shutdown จริงในรอบ [Hosted 100 ระยะสั้น](../p5-hosted-100-readiness/HOSTED_PASS_TH.md) แต่ไม่อ้างว่ารอบ 1h หรือกรณีนี้ผ่านบน Railway.

P0–P6 โค้ด/ทดสอบ/พร้อมเปิดจริง **100/100/n/a, 90/95/80, 90/98/65, 88/98/46, 76/95/77, 99/99/30, 0/0/0**, รวม **79.20/87.35/55.37**. ขั้นถัดไป: รวม staged-source journal + restart NEVER readback + scoped stop adapter กับ runner 1h และเก็บหลักฐานเบรกแบบ end-to-end ก่อนขอ scope/วงเงินใหม่. 1h/6h/24h และ 10K ยังไม่รัน.

ทำซ้ำ: `node --test qa/p5-hosted-sustained-readiness/soak-reconcile.test.cjs`.
