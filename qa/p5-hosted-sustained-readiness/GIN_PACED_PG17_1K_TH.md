# Lucky Game: ดัชนีที่นั่งกับ autovacuum ระหว่างเล่น (PG17)

ต่อจาก [รอบวัดพื้นที่แบบเร่ง](ROOM_CHURN_PG17_1K_TH.md) ด้วยฐาน PostgreSQL 17.12 ทิ้งได้บน loopback, catalog และ fenced writer รุ่นเดียวกัน ใช้ 25 ห้อง / 100 ตัวตนจำลอง ต่อ lease 12 ชุด ชุดละ 25 ห้อง ทุก 10 วินาที (ชุดแรกที่เวลา 0) ระยะประมาณ 110 วินาที ครึ่งหลังเพิ่มการทอยตามกติกาชุดละ 50 ครั้ง. ไม่เปลี่ยนค่า autovacuum, GIN หรือดัชนี เปิดเฉพาะ log ของ maintenance และติดตั้ง `pgstattuple` ลงฐานทดลองเพื่ออ่านตัวนับ

- ผ่าน 1/1: 300 renewals + 300 turns = 600 room updates / 0 HOT, 25 ห้อง live, จบและเปิดใหม่ 5 ห้อง, รางวัลชนะ +10 ห้ารายการ, receipts/revisions/ตัวนับ 300 เท่ากัน
- ค่า `pgstatginindex` หลังเริ่มเพิ่มจาก 1 page/25 tuples เป็น 4/325 ณ ~70 วินาที ระหว่าง ~70–80 วินาที log ยืนยัน autoVACUUM และ autoANALYZE ของ `rooms`; สแนปช็อตถัดไปเหลือ 1/75 หลังเขียนชุดใหม่. รอบสุดท้าย 3/300. manual VACUUM หลังจบล้างเป็น 0/0. ไม่พบ pending ถึงค่า 4 MB หรือการล้าง inline จากข้ามเพดานในงานนี้
- พื้นที่ main fork ของ GIN 24,576 → 49,152 ไบต์, recovery B-tree 16,384 → 40,960 ไบต์ ทั้งคู่ไม่เปลี่ยนใน manual VACUUM ท้ายรอบ. แยกจากยอดรวมดัชนีทุก fork. ดู [ตัวเลขรายชุด](gin-paced-pg17.json) รวม log เวลา, WAL LSN, สถานะ autovacuum, และขนาดรายดัชนี
- อ่าน **SQL เดียวกับ fresh-seat lookup** จาก `game-store.cjs` ผ่าน writer สิทธิ์จำกัดจริง 12 ครั้ง/เงื่อนไข/หน้าต่าง. ที่นั่งอยู่ได้ห้องถูกต้อง, ที่นั่งไม่อยู่ได้ศูนย์แถว. ทั้งสองใช้ bitmap scan ผ่าน **recovery B-tree** ใน 8 หน้าต่างแรก และ **sequential scan** ใน 4 หน้าต่างหลัง; ไม่เลือก GIN เลย. p95 ต่อหน้าต่าง (ตัวอย่าง 12 ครั้งจึงเป็นค่าสูงสุด) อยู่ที่ราว 0.60–2.01 ms เมื่อพบที่นั่ง และ 0.57–1.83 ms เมื่อไม่พบ. วัด client-to-DB บน loopback หลังจบชุดเขียน ไม่รวม Auth, คิวข้ามเครื่อง, การรอ pool หรือเวลาจนกลับมาเล่นได้ และไม่พิสูจน์ว่า autovacuum ทำให้เลือกรูปแบบใดหรือไม่มี latency tail
- ใน [PostgreSQL 17](https://www.postgresql.org/docs/17/gin.html#GIN-FAST-UPDATE) เมื่อแผนใช้ GIN คำค้นต้องดู pending list ด้วย และอาจล้าง inline เมื่อเต็ม แต่ผลจริงรอบนี้ใช้คนละแผน จึงไม่ปรับ fastupdate/threshold หรืออ้างว่าพบปัญหาบน Supabase

ใช้ checkout ของ [`67f8d64c`](https://github.com/jtkmanga/Lucky-Game-GDevelop/commit/67f8d64ca94522d61db7fbedd3684d545a08f18f) และ package versions ของ lockfile เดิม. ใช้ PostgreSQL 17 ที่มี extension `pgstattuple`, port loopback ว่าง (ค่าเริ่ม 55581), และ `NODE_PATH` ที่ resolve `pg` จาก lockfile ได้:

```sh
pin=/path/to/checkout-at-67f8d64c
PGBIN=/path/to/pg17/bin PINNED_CATALOG_DIR="$pin/qa/p5-private-sgsoak/catalog" \
  LUCKY_REHEARSAL_RUNTIME="$pin/private-sgsoak-dist" \
  bash qa/p5-hosted-sustained-readiness/operator/gin-paced/run-gin-paced.sh
```

หลักฐานรองรับการเก็บค่าตั้งต้น ไม่ใช่การรับรองขนาด 1,000/10,000 คน. ขั้นถัดไปถ้าจะเปลี่ยน index คือวัดแผนและ lookup ภายใต้จำนวนห้องจบสะสมใกล้เพดาน พร้อมการอ่านระหว่างเขียนจากหลาย session; ห้ามขยายจำนวนห้องหรือปิด guard ในระบบจริงเพื่อทำเทสต์นี้. ไม่แตะ Railway, Supabase, UI v12 หรือ Production ค่าใช้จ่ายเพิ่ม $0 คะแนนความพร้อมไม่เปลี่ยน
