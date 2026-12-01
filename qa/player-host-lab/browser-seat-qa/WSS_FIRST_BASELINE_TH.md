# WSS-first QA baseline

ตั้ง `LUCKY_LAB_WSS_ONLY=1` กับ `bash wss-host-loss-run.sh` เพื่อวัด candidate โดยปิดการเจรจา WebRTC จริง. ใน pilot แยกใช้ `QA_WSS_ONLY=1` ภายใต้ guard เดิม ไม่เปลี่ยน runtime เดิมเมื่อไม่ตั้งค่า. Browser ไม่เปิด ICE/STUN, server ปฏิเสธ path/signal/ice และส่งผลที่เซ็นแล้วผ่าน WSS ไปทุกที่นั่ง. ไม่เปลี่ยน UI v12, authority, คะแนน หรือเปิดบริการจริง; โค้ด P2P ยังคงอยู่.

Chromium 4 ที่นั่งในเครื่อง: เล่น 4 ตาขณะ Host ถูกจำลองค้าง, migrate 1, rev 4 ตรง / ช่อง 3,3,3,3, ผลเซ็นแล้ว WSS 16/16, snapshot 0, missing 0, repair 0, P2P/ICE/signaling 0. จากกดทอยจนทุกเบราว์เซอร์ตรงกัน 112–130 ms (local, ไม่ใช่ network RTT/10K performance). ทำเพราะ baseline ใหม่ตัดการเจรจา P2P; ไม่ทดสอบมือถือเดิมซ้ำ. ค่าใช้จ่ายเพิ่ม $0 ไม่เข้าฐาน Supabase จริง ไม่ deploy. P0–P6 คง readiness 55.37%; ดูรายละเอียดใน [cost pack](../v3/WSS_FIRST_BUDGET_1000_TH.md).

ถัดไปวัด egress จาก settlement/auth/read/reconnect ด้วย fixture ไม่ใช้ quota จริง. ต้องมี headroom จริงก่อน hosted DB tests และวัด 10K/soak ตามที่อนุมัติแยก.
