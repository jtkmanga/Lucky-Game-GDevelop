# Lucky Game: ภาระตรวจตัวตนก่อนขยายเป็น 1,000 คน

## แยกหลักฐานสองเส้นทาง

- Railway Singapore Private รุ่น [`67f8d64c`](https://github.com/jtkmanga/Lucky-Game-GDevelop/blob/67f8d64ca94522d61db7fbedd3684d545a08f18f/private-sgsoak-dist/backend/railway/secure-server.cjs#L912-L937) ใช้ตัวตรวจ identity จำลองในตัว ไม่ได้เรียก Supabase Auth ต่อคน ผล 100 คนเล่นครบ 60 นาทีจึงยืนยันเกมและฐานข้อมูลภายใต้ชุด QA ไม่ใช่ความจุของระบบล็อกอินจริง
- Ordinary Staging [`56e41aa8`](https://github.com/jtkmanga/Lucky-Game-GDevelop/blob/56e41aa8b6d70fc024e59d97bcad47de6a558f88/backend/railway/secure-server.cjs#L324-L340) ตรวจโทเคนด้วย `GET /auth/v1/user` ให้ครบก่อนเข้าคิวหรือค้นหาที่นั่งเดิมทุกครั้งที่ join/resume เข้าเงื่อนไข ข้อผิดพลาดหลายสาเหตุแสดงข้อความเดียวกันทาง WebSocket แต่ผลปฏิเสธยังคงเดิม เก็บ [หลักฐาน Google สี่บัญชี](https://github.com/jtkmanga/Lucky-Game-GDevelop/commit/9c6de474253fef7e4cce5259b530c28a9d329a41) แยกไว้ ไม่ขอให้เจ้าของล็อกอินซ้ำ
- [ข้อมูลรอบ 100 คน](soak-67f8d64c-60m.json): ถ้าทุก intent เข้าเส้นทางจริง จะมี 100 ครั้งตอนเข้าแรก + 225×4 ตอนเริ่มแมตช์ใหม่ + 25 ตอน reconnect = 1,025 GET ในหนึ่งชั่วโมง แบบจำลองคูณสิบได้ 10,250 GET รวม 9,000 จาก rematch; หน้าต่างใหญ่สุดมี 24 rematch หรือ 960 GET เฉพาะ rematch เมื่อคูณสิบ ไม่รวม refresh/retries ไม่ใช่ traffic จริงหรือข้อสรุปเรื่องโควตา
- [เอกสาร Supabase](https://supabase.com/docs/guides/auth/rate-limits) จัดกลุ่มตาม path แต่ [โค้ด upstream](https://github.com/supabase/auth/blob/master/internal/api/api.go#L1665-L1669) ผูก limiter ที่เห็นกับ PUT ไม่ใช่ GET จึงไม่ใช้ตัวเลข 30/5 นาทีเป็นเพดาน GET ของโครงการที่โฮสต์จริง

## ทดสอบออฟไลน์

ใช้ Node 24 กับ adapter จาก SHA ด้านบนที่ตรวจ SHA-256 ก่อนทำงาน ใช้ synthetic token เดียวโดยตั้งใจเพื่อทดสอบว่าการตรวจซ้ำไม่ถูกข้าม ไม่จำลองผู้เล่น 100 บัญชีจริง VM ให้เฉพาะ fetch จำลองและ fixture config ไม่มี network, DB, WebSocket หรือ Google

```sh
git show 56e41aa8b6d70fc024e59d97bcad47de6a558f88:backend/auth/supabase-access-token.cjs > /tmp/lucky-pinned-auth.cjs
PINNED_ADAPTER=/tmp/lucky-pinned-auth.cjs node --test qa/p5-hosted-sustained-readiness/operator/auth-boundary.test.cjs
```

ผ่าน 3/3: (1) burst 100 + rematch 4 + reconnect แบบอนุกรม 25 รวม 129 GET; peak 100 / 4 / 1 ตามลำดับ (2) จำลอง 401, 429, 503 และ audience ไม่ตรง ทุกกรณีปฏิเสธเหมือนกัน จากนั้น request ที่ถูกต้องผ่าน (3) ยืนยันค่า deadline 5,000 ms และการปฏิเสธเมื่อ signal ถูก abort แบบกำหนดเวลาเอง ไม่ใช่การวัด timeout จริง 5 วินาทีหรือ latency ของผู้ให้บริการ

ขั้นถัดไปสำหรับเส้นทางนี้: ทดสอบ join/resume ถึง room-ready ผ่าน WebSocket ในเครื่อง แยกตัวนับ auth accepted/rejected, provider busy/unavailable และ timeout โดยยัง fail closed ไม่เก็บโทเคนหรือข้อมูลระบุตัวผู้เล่น จึงค่อยพิจารณาการเทียบกับ staging ที่ได้รับอนุมัติ การจำลองนี้ไม่เปลี่ยนแอป, UI v12, สถานะ P0–P6, ระบบโฮสต์ หรือค่าใช้จ่าย ($0 เพิ่ม) ไม่อนุมัติหรือรับรองการทดสอบ 1,000/10,000 คน
