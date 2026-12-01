# Lucky Game: ให้ระบบข้ามเทิร์นได้เมื่อนาฬิกาขยับถอย

รอบออฟไลน์ตรวจโค้ด scheduler/transition ของ [Railway Private `67f8d64c`](https://github.com/jtkmanga/Lucky-Game-GDevelop/blob/67f8d64ca94522d61db7fbedd3684d545a08f18f/private-sgsoak-dist/backend/railway/secure-server.cjs#L814-L895) โดยตรึง SHA-256 และฉีดนาฬิกาเฉพาะ fixture ไม่เปลี่ยนนาฬิกาเครื่องหรือยิง traffic. รุ่นเดิมตั้ง timer จากระยะเวลาคงเหลือ แต่เมื่อ callback ตื่นและ wall clock ยังไม่ถึง deadline จะออกโดยไม่ตั้ง timer อีก. แพตช์ candidate ตั้ง timer ใหม่เฉพาะเมื่อยังเป็น room object ปัจจุบัน; ใช้ deadline เดิม ไม่แก้กติกา 20 วินาที ไม่เปลี่ยน fencing ที่ฐานข้อมูล และไม่ทอยแทนผู้เล่น.

**ผ่าน 9/9 ในเครื่อง** รวมการอ่านยืนยัน PostgreSQL 17 จริง:

- นาฬิกาคงที่ ทั้งรุ่นเดิมและ candidate ข้ามหนึ่งครั้งที่ +20,001 ms และตั้ง timer เทิร์นถัดไป.
- ฉีดนาฬิกาถอย 500 ms: callback แรกตื่นที่เวลาผ่านไป 20,001 ms ขณะที่ wall clock เพิ่ง +19,501 ms. รุ่นเดิมไม่ข้ามและไม่เหลือ timer. Candidate ตั้งซ้ำแล้วข้ามครั้งเดียวที่ elapsed +20,501 ms (wall +20,001 ms), และตั้ง timer เทิร์นใหม่.
- การทอยที่เริ่มถูกต้องและยัง commit อยู่ตอน callback ตื่น ใช้ busy retry เดิม; เมื่อ commit ทอยจบมีเพียงหนึ่ง roll transition และไม่มี skip ซ้ำ. กรณีห้องหยุด, ขอบเขตปิด, revision เก่า หรือ room object ไม่อยู่ในทะเบียนตอน callback ตื่นก่อนกำหนด ไม่เขียนและไม่ตั้งซ้ำ.
- Writer กับ PostgreSQL จำกัดสิทธิ์ตาม catalog จริง: เมื่อ owner ถูกต้องได้ revision 1, เปลี่ยนผู้เล่นเป็นลำดับ 1, timeout receipt 1, ไม่มีการทอยหรือรางวัล. ตัวนับ receipt รวมเท่ากับ 1. เมื่อ DB owner ไม่ตรง revision/ผู้เล่นเดิม, 0 receipt, 0 award และห้องถูกหยุด. ใช้ scheduler/advance จริงภายใต้ virtual callbacks; ไม่ใช่การรัน Railway listener ครบหรือเปลี่ยนเวลาจริง.

```sh
pin=/path/to/checkout-at-67f8d64c
fixture=qa/p5-hosted-sustained-readiness/operator/turn-timer
work=$(mktemp -d)
mkdir -p "$work/backend/railway"
cp "$pin/private-sgsoak-dist/backend/railway/secure-server.cjs" "$work/backend/railway/"
patch -d "$work" -p1 < "$fixture/rearm.patch"
PGBIN=/path/to/pg17/bin PINNED_CATALOG_DIR="$pin/qa/p5-private-sgsoak/catalog" \
  LUCKY_REHEARSAL_RUNTIME="$pin/private-sgsoak-dist" EARLY_REARM_LISTENER="$work/backend/railway/secure-server.cjs" \
  bash "$fixture/run-pg17.sh"
```

ใช้ dependencies เดิมจาก lockfile ของ `private-sgsoak-dist` ผ่าน `NODE_PATH` เมื่อจำเป็น. แพตช์อยู่เฉพาะในชุดทดลอง ยังไม่เปลี่ยน Railway, Supabase หรือ UI v12 และไม่มีค่าใช้จ่ายเพิ่ม. รอบ 49 นาทีเดิมมี skip ที่ DB แล้วแต่ runner เปรียบเทียบเวลาไม่ผ่าน เป็นคนละสาเหตุกับ fixture นี้; หลักฐาน 25 skips ในรอบ 60 นาทียังใช้ได้. ขั้นถัดไปประกอบแพตช์กับ candidate ที่จะทดสอบและตรวจผ่าน loopback จริงร่วมกับเส้นทาง reconnect/rematch โดยไม่ต้องรัน hosted hour เดิมซ้ำเพื่อพิสูจน์กรณีนี้. ไม่เปลี่ยน P0–P6 หรือรับรอง 1,000/10,000 คน.
