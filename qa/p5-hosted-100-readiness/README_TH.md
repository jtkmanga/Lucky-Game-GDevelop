# งานถัดไป: 100 ผู้เล่นจำลอง / 25 Free4 rooms (เตรียมแบบ offline เท่านั้น)

เริ่มตรวจรุ่นที่จะขยายแล้วด้วย [source audit](capacity-delta.cjs) และ [ผล](audit.json). ใช้จาก package root ที่ตรึง `d95cbb24/private-sg20-dist`: `node capacity-delta.cjs /absolute/private-sg20-dist`. Cap ปัจจุบัน 20/5, 10 sockets ต่อ listener, 4 ตาต่อห้อง, 120s. ดังนั้น runner เดิม **ไม่สามารถ** ใช้ hosted 100 ด้วยการแก้ manifest อย่างเดียว. เป้าหมาย 50 สายต่อ listener ยังเหลือ 14 ภายใต้ observer batch cap 64 ต่อฝั่ง แต่ยังไม่ใช่ผล capacity. ไม่แก้ cap manifest หรือ activate บริการในรอบนี้.

หลักฐานนำกลับมาใช้:
- Hosted 20/5: [ผล](../p5-private-sg20-d15/HOSTED_PASS_TH.md), start/managed TLS/writer/3 exact remove ผ่าน; join 1,244ms, roll p95 396ms แบบ room-turn.
- Local 100/25 เดิมผ่าน 61.585s, 125 rolls, 75 real deadline skips, 50 cross-listener resumes, 800 matching snapshots, 0 deadlocks. ค่า p95 เป็น per-packet ไม่เทียบตรงกับ hosted room-turn. ไม่รัน local 100 เดิมซ้ำเพื่อเพิ่มคะแนน.

เกณฑ์เตรียม candidate แยก: (1) pin package ใหม่ที่มี DB roster/room/receipt cap, stale cleanup marker และ listener cap 50/50 ตรงกัน (2) runner เก็บ initial board/deadline equality, แยก n/p95/p99/max และ histogram 4+0/3+1/2+2 แบบไม่เก็บ UID; อย่าเพิ่ม reconnect จนมี state + scope รองรับ (3) ใช้ private two-listener native test เฉพาะส่วนที่เปลี่ยน พร้อมตรวจ teardown ทั้งหมด (4) ก่อน hosted รู้ต้นทุน/ที่ว่าง/entropy/เวลา, มี budget และ scope ใหม่ที่เจาะจง, ใช้ A/B readiness ก่อน runner เหมือนรอบ 20. เมื่อได้ 100 บน hosted ค่อยวัด sustained 1h ตาม Master Plan; 1K/10K ยังไม่ผ่าน. เพิ่ม **$0** จากการตรวจนี้.
