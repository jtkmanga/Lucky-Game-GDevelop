# P5: สำรอง receipt หลัง runner หยุดส่งคำสั่ง

**สรุป:** ต้องกัน receipt สำหรับช่วงปิดงานแยกจากช่วงเล่น. [หลักฐาน 100 คน](./soak-67f8d64c-60m.json) มี 34 timeout receipts หลังเป้าหมายครบชั่วโมง. รุ่นเดิมให้ runner drain ได้ 12 วินาที แต่ timer ของ listener ยังทำงานได้ก่อน listener หยุดหรือถึงเงื่อนไข DB. รอบเดิมยืนยันการลบ listener สุดท้ายหลังจบ 68.781 วินาที; เส้นตาย watchdog อยู่ที่ +278.064 วินาที และ intake ของ DB ที่ +355.762 วินาที. ไม่เปลี่ยนผลเล่น 60 นาทีหรือเวลายืนยันล้างข้อมูล.

| กรอบเวลาเมื่อจำลอง 250 ห้องที่ยังเปิดอยู่ | Timeout receipts: เหลื่อม / พร้อมกัน |
|---|---:|
| Drain +12 s | 150 / 250 |
| เวลาลบ listener รอบเก่า +68.781 s | 860 / 1,000 |
| เส้นตาย watchdog เดิม +278.064 s | 3,476 / 3,500 |
| Intake DB เดิม +355.762 s | 4,447 / 4,500 |

ตัวเลขเป็นแบบจำลอง timer พร้อม commit ทันที ไม่ใช่การวัดโฮสต์หรือเพดานรับประกัน. ถ้าจัด 179,750 โอกาสทอยตาม [ตาราง 1,000 คน](./WORKLOAD_COVERAGE_1K_TH.md), cap ตัวอย่าง 180,000 เหลือเพียง 250 ก่อนนับ skip, late และ tail. ต้องออกแบบ reserve ตามเวลาหยุดที่ยืนยันได้และ workload ที่อนุมัติ ไม่ใช้ค่า 34 × 10 เป็นเพดาน.

**ทดสอบ PG17 จริงในเครื่อง 1/1:** ด้วย scoped catalog เดิมและ cutoff เร่งเวลาในฐานชั่วคราว. เขียน timeout จำลอง 2 รายการจาก transaction ที่เริ่มก่อน intake, หนึ่งรายการเขียนหลัง intake; transaction ใหม่ถูก RLS ปฏิเสธ. Transaction ที่เปิดค้างเกิน 1,200 ms ถูกปิด. เมื่อถึง expiry ฟังก์ชันตรวจอายุเป็น false. ยอด receipt/counter/revision ตรงกัน 2/2/2. นี่เป็นการตรวจเงื่อนไข DB ไม่ใช่การซ้อมหยุด Railway หรือการรับรองว่า COMMIT ทุกแบบหยุดตรงเวลา.

**งานถัดไป:** ทำ timeline เดียวสำหรับ dispatch ล่าสุด, drain, intake, expiry, คำสั่งหยุด และเวลาที่ provider ยืนยันการหยุด. ซ้อม slow removal และ DB ยังตอบได้. แยก roll/timeout หลัง cutoff จาก planned fault ในช่วงเล่น, ตรวจไม่เขียนใหม่ภายหลัง effective gate และอ่านยอด durable หลัง quiescence ก่อนล้าง QA. ตรวจ [งบห้องสะสม](./LIFETIME_ROOM_BUDGET_1K_TH.md) แยกจาก receipt. ไม่เพิ่มค่าใช้จ่ายและไม่ deploy.

ทำซ้ำ: วาง `run.sh` และ `shutdown-tail.test.cjs` ใน `test/` ข้าง `catalog/` ของ fixture 100 คน, ตั้ง `PGBIN` เป็น PostgreSQL 17 bin และ `NODE_PATH` ให้พบ pg, แล้วรัน `bash test/run.sh`. ใช้เฉพาะ DB ที่สคริปต์สร้างบน loopback.
