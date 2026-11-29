# P5: ซ้อมจำกัดสิทธิ์เขียน 20 ที่นั่ง / 5 ห้อง (PostgreSQL แบบทิ้งหลังทดสอบ)

**ผล: ผ่าน 3/3 ในเครื่อง**. นี่คือการทดสอบสิทธิ์และธุรกรรมของฐานข้อมูลแยก ไม่ใช่ runtime เกม ไม่ใช่ migration สำหรับ Supabase และไม่ใช่ผลโหลด hosted. ใช้ scratch PostgreSQL 17.12 บน localhost กับ Node 24.22.3. ไม่ใช้โปรเจกต์ ค่า secret หรือบัญชี Google จริง ไม่ Deploy และค่าใช้จ่ายคลาวด์เพิ่ม $0.

- ผู้ควบคุมตรึง binding ของ login, run ID, 20 UID จำลอง, 5 room IDs และ cutoff ไว้ก่อน. Login ไม่ inherit, ไม่มีสิทธิ์ตารางและสวม owner ไม่ได้; มีเพียง execute สองคำสั่งใน schema QA. เจ้าของฟังก์ชัน NOLOGIN และไม่ได้เป็น superuser/BYPASSRLS. ตรึง search path และเพิกถอน PUBLIC execute ในธุรกรรมเดียวกับการสร้าง ตาม [แนวทาง PostgreSQL](https://www.postgresql.org/docs/17/sql-createfunction.html#SQL-CREATEFUNCTION-SECURITY). ไม่แตะ schema เกมจริง, Auth, คะแนน หรือคำสั่งชำระเงิน.
- สอง connection ชิง roster เดียวพร้อมกันผ่านหนึ่ง; ส่งสมาชิกซ้ำ, ไม่ครบ, นอก roster และ run อื่นไม่ได้. Row lock ระดับ run คุม allocation พร้อมกัน; unique constraint คุม UID ต่อ run. ห้องที่ 6 ถูกปฏิเสธแม้เอา membership ทดสอบออกชั่วคราวในธุรกรรมแล้ว rollback. ผลจริงทุกครั้ง: 5 ห้อง, 20 ที่นั่ง, 20 receipts. Roll แข่ง revision เดียวผ่านหนึ่ง; ข้ามห้อง ผิดตา ค่าไม่อยู่ใน 1–6 และตาที่ 5 ถูกปฏิเสธ. FK ตรวจ actor อยู่ในห้องนั้นด้วย. ครอบเฉพาะรอบแรก 4 ตา ไม่ใช่ engine scoring หรือการตรวจผลลูกเต๋า.
- สองคำสั่งรอ lock จริงก่อน cutoff; หลังปล่อย lock ทั้งสองถูกปฏิเสธโดยเวลาฐานข้อมูล (ไม่ใช่เวลาที่เริ่ม transaction). ใช้ [clock_timestamp()](https://www.postgresql.org/docs/17/functions-datetime.html#FUNCTIONS-DATETIME-CURRENT). ไม่พบการเขียนเพิ่มจากคำสั่งที่ตรวจ. ตัด NOLOGIN, terminate สอง connection (หนึ่งค้างใน transaction), connect ใหม่ถูกปฏิเสธ, อ่านกลับ 0 session / 0 scoped rows. Sentinel อีก run ยังเดิม. หยุด cluster และลบ scratch ครบทุกครั้ง. การหมดอายุ SQL **ไม่** พิสูจน์ว่าธุรกรรมที่เขียนสำเร็จก่อน cutoff จะ commit ทีหลังไม่ได้ ต้องมีตัวหยุด session และ readback แยก; สิ่งนี้ไม่ใช่ proof ของ process death หรือ provider billing cutoff.
- Burst ยืนยันการจัด 5 ห้องใน DB **4.11–5.72ms**; ช่วง receipt batch หลังการแข่งใบแรก **2.90–5.12ms** ไม่รวม TLS/เครือข่าย/เฟรมเกม/การจัดคิวจริง ไม่ใช้สรุปขนาดเครื่องหรืองบ. [ผลแต่ละรอบ](./RESULTS.json). ความพร้อมเปิดจริงยัง **55.37%**.

## วิธีรัน
ใช้ dependency `pg` จาก lockfile runtime และ PostgreSQL 17 (ผู้ใช้ shell ที่ไม่ใช่ root):
```sh
PGBIN=/path/to/pg17/bin NODE_PATH="$PWD/railway-runtime/node_modules" \
  bash qa/p5-multi-writer-d15/run-local.sh
```
สคริปต์เริ่มฐานใหม่เอง ไม่รับ URL ภายนอก; SQL ตรวจชื่อฐานและผู้ใช้เฉพาะ fixture กับ interface loopback. เรียกผ่านสคริปต์เท่านั้น ไม่ใช้ SQL นี้กับฐานอื่น.

## งานถัดไปก่อนเปิด hosted
ต่อแนวคิด slot/binding กับจุด allocate, generation/relay และ turn commit ของ **runtime ที่ pin จริง** ในฐาน disposable ที่แยกจาก Staging. ตรวจ no-score รอบแรก, duplicate/reconnect, cutoff ของ socket และ DB, งาน cleanup ที่ยังทำได้หากตัว runner หาย. ค่อยเลือกทาง private และวัดต้นทุนก่อนขออนุมัติ hosted **20/5**. ไม่ขยาย writer ห้องเดียวของ Staging เดิม ไม่ใช้ Google identities เดิมรับโหลด และไม่เริ่ม 100 hosted, 10K หรือ soak ด้วยผลนี้.

## เช็กเพิ่ม: ตัด session ที่มี receipt ยังไม่ commit

ซ้อมเพิ่ม **3/3** ด้วย binding ใหม่ในฐานชั่วคราวเดิม: writer เปิด transaction และบันทึกตาที่ 1 ก่อน cutoff (เห็น revision 1 ใน transaction ของตัวเอง แต่ observer ยังเห็น 0). หลังนาฬิกาฐานถึง cutoff ผู้ควบคุมตั้ง NOLOGIN และ terminate session ที่ถือ transaction จริง. ผลทุกครั้ง: revision ที่ commit อยู่ 0, receipt ที่ commit 0, writer sessions 0, sentinel ยังอยู่. ชุดห้าห้องถูก run ซ้ำเป็น regression ทุกครั้งและผ่านครบ (เวลาจัด 5 ห้อง **3.91–6.04ms**; receipt batch **3.24–3.72ms**). ยังมีช่องระหว่าง cutoff และการ terminate จึงไม่ใช่หลักฐานว่าระบบ hosted ฆ่า transaction ได้เอง หรือว่า writer ที่ commit ก่อนถูก terminate จะถูกย้อนอัตโนมัติ.
