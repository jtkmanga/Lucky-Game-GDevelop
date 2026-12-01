# P5: พัก Railway 1K เพราะโควตา Supabase และตรวจตัวเลือกเป้าหมายแบบไม่สั่งหยุด

## ผลจริงจากบัญชี (1 ธ.ค. 2026, อ่านอย่างเดียว)

- Supabase Dashboard → Usage → All projects / Current billing cycle **25 พ.ย.–25 ธ.ค. 2026**: uncached egress **8.676 / 5 GB (174%)**. เหลือสำหรับ pilot **0 GB** เทียบกับเกณฑ์เตรียม ≥1.0 GB. หน้าเดียวกันเตือนว่าองค์กรเกิน egress รอบก่อน, มีช่วงผ่อนผันถึง **31 ธ.ค. 2026**, และอาจจำกัดการใช้งานตาม Fair Use หลังจากนั้น. หน้าแสดงข้อมูลอาจช้าถึงหนึ่งชั่วโมง. ไม่อ้างว่าเลขทั้งองค์กรเป็นของ Lucky Game เพียงโปรเจกต์เดียว หรือการจำกัดจะเกิดแน่วันที่นั้น. ดู [คำอธิบายการนับ egress ของ Supabase](https://supabase.com/docs/guides/platform/manage-your-usage/egress).
- Dashboard สรุป Database Size **0.029 / 0.5 GB**. SQL readback ของ Staging (07:10:03 UTC): ฐาน 13,358,771 bytes, Postgres `max_connections=60`, reserved superuser 3, client backends 5 รวมการตรวจ, schema QA เก่า 0, `transaction_read_only=off`. ตัวเลขฐาน SQL ไม่เท่ากับโควตาเฉลี่ยขององค์กร/พื้นที่ดิสก์จริง; ยังไม่ยืนยัน disk headroom หรือ effective writer pool สำหรับ 1K. ภาวะ active/read-write ไม่ได้ทำให้โควตา egress ที่เกินกลับมาใช้ได้.
- **HOLD:** ไม่เริ่ม pilot, ไม่เพิ่มโหลด Supabase, ไม่เปลี่ยนแพ็กเกจ, ไม่ตั้ง workspace hard limit หรือย้ายโปรเจกต์เพื่อหลบโควตา. ตรวจ Usage รอบใหม่และสถานะ Fair Use ก่อนตั้งค่า; หากยังเหลือไม่ถึงเกณฑ์ไม่ deploy แม้จบงานออฟไลน์แล้ว. ทำงาน offline ลดขนาด feed ที่ revision เปลี่ยนโดยไม่ลดความถูกต้องของ state ได้ระหว่างนี้.

## Railway dry-run

อ่าน `get_status` ด้วย environment ที่ระบุ และ `list_deployments` ใน environment เดียวกัน: Staging ปกติยัง **SUCCESS**, exact SHA `56e41aa8`, ไม่เห็น pending work; deployment Singapore รุ่น QA เก่าใน Staging เป็น REMOVED. เมื่ออ่าน environment ชั่วคราวที่ลบของรอบ 100 คนแยกออกมา connector คืน INVALID_ARGUMENT; ไม่ตีความว่าเป็นสัญญาณ READY หรืออนุญาตใช้ซ้ำ. ไม่อ่าน/เปลี่ยน Production ไม่สั่งหยุด Staging. [เอกสาร Railway Deployment Actions](https://docs.railway.com/deployments/deployment-actions) แยกการ remove deployment ออกจากแค่ process ออก; ยังไม่ได้ทดสอบ mutation รอบ 1K.

[ตัวตรวจ readback](operator/railway-1k-dryrun/adapter.cjs) ไม่รับตัวสั่ง stop และคืนเพียงรายการ `wouldStop` หลังตรวจ project / private environment / 6 service+deployment IDs / latest exact SHA / Singapore / สถานะไม่มี staged patch. ปฏิเสธ Staging ที่กันไว้, identity เปลี่ยน, region ผิด, URL สาธารณะ, replica count ที่ไม่ยืนยัน หรือมี pending งาน. **เทสต์จำลอง 6/6**; ตรวจผล read-only จากของจริงว่า Staging ที่รู้จักต้องกันไว้ พร้อมตัวตรวจโควตาจริงคืน HOLD. ยังไม่มี 6 deployment IDs ของ pilot ให้ทดสอบบน provider. สิ่งที่อ่านจาก URL deployment ไม่แทนการตรวจ domain/TCP proxy เป็นราย service ก่อนเริ่มงาน. ไม่เรียก stop/deploy/เปลี่ยน config, ค่าเพิ่ม **$0**. UI v12/Production/เงินจริงไม่เปลี่ยน; P0–P6 คงเดิม.

[ผลที่บันทึก](operator/railway-1k-dryrun/results.json) · [เทสต์](operator/railway-1k-dryrun/adapter.test.cjs) · [ร่าง pilot เดิม](RAILWAY_1K_PILOT_DRAFT_TH.md). การอนุมัติงบอย่างเดียวไม่แก้ HOLD นี้.
