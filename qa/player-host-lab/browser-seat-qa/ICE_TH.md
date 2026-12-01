# Lucky Game: แก้การส่ง ICE ช้าและแยกปัญหา Chromium

**แก้ที่ตรวจพบในโค้ด:** รุ่นก่อนรอรวม ICE ใน SDP ได้ 1 วินาทีแล้วส่งครั้งเดียว; candidate ที่เข้าหลังจากนั้นไม่มีทางส่ง. เปลี่ยนเป็นส่ง offer/answer ทันทีแล้วทยอยส่ง candidate เมื่อพบ ([RFC 8838](https://www.rfc-editor.org/rfc/rfc8838.html)). เก็บรายการไปจน remote description พร้อม, จำกัด 32 รายการต่อฝั่ง/คู่, กัน epoch เดิมหลัง Host ย้าย และส่ง end-of-candidates ครั้งเดียวสำหรับ DataChannel ชุดเดียว. การส่ง WSS จำกัดที่นั่ง/Host/epoch; ไม่บันทึก candidate, SDP หรือ IP ลงหลักฐาน. ยังไม่ได้ทำ ICE restart ภายใน epoch เดิมบนเครือข่ายมือถือ; ใช้ WSS เป็นทางสำรองและทดสอบการกลับมาภายหลัง ไม่ลดความปลอดภัยเพื่อบังคับให้ ICE ผ่าน.

- [กติกา signaling/ICE 9/9](trickle.tap) ครอบคลุม candidate หลัง offer, ก่อน remote SDP, epoch เดิม และเพดานคิว. 
- [WebRTC จริงใน werift บน loopback](trickle-rtc.jsonl): SDP 2 ชุดไม่มี candidate, จงใจหน่วง candidate คนละ 150 ms แล้วยังเปิด DataChannel และส่งข้อความได้ใน **421.91 ms** รวมกระบวนการ; ส่ง candidate 2 และ end marker 2. ไม่ใช้ STUN, TURN หรือเบราว์เซอร์ในชุดนี้.
- [Chromium 4 ที่นั่ง](trickle-browser.jsonl): offer/answer 6 รายการผ่านจริง แต่ยังไม่เกิด ICE candidate/สัญญาณ candidate ในช่วงวัด. แล็บนี้เรียก enumerate network interfaces จากระบบไม่ได้ (`uv_interface_addresses`, errno 1); เป็นหลักฐานสอดคล้องกับปัญหาสภาพแวดล้อม ไม่สรุปว่า Chromium/Safari มือถือจะมีปัญหาเดียวกัน. WSS เล่น 4 ตาพร้อม signed receipt, ย้าย Host และกลับมาได้ใน **473.7 ms** (ตัวอย่างเดียว ไม่ใช่ผลมือถือ).
- รอบนี้ **$0 เพิ่ม**. ไม่ deploy, ไม่เพิ่มบริการ STUN/TURN ที่เชื่อมภายนอก, ไม่เปลี่ยน UI v12/main/Production/เงินจริง. 10K/24h และ ฿447 ยังไม่ยืนยัน.

ถัดไปคือต่อหน้าควบคุม QA สำหรับมือถือเฉพาะผู้ทดสอบให้เปิดเกม/จับเวลาได้โดยไม่ใช้ CDP และ pin artifact สำหรับ Private Railway; ต้องมีเส้นทางและวงเงินเฉพาะรอบก่อน deploy. ไม่ต้องรัน chromium 4 ที่นั่งเพื่อหา candidates แบบเดิมซ้ำในสภาพแล็บนี้. ใช้ [แผนตรวจรับมือถือ](../v10/PRIVATE_PILOT_TH.md) วัดสัดส่วนที่เชื่อมตรงจริง, WSS fallback และผลล็อกจอ/สลับเครือข่าย.

```sh
# Node 24; ตั้ง LUCKY_WERIFT_PATH, LUCKY_CHROMIUM, LUCKY_WS_PATH, LUCKY_RULES_PATH
node --test trickle.test.mjs signal-scope.test.mjs
timeout 15s node trickle-rtc.mjs
bash run.sh
```
