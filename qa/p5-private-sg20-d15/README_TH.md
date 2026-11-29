# P5: Singapore private 20/5 — แยก namespace โดยไม่เพิ่มฐานถาวร

**สถานะ: ทดสอบ candidate ในเครื่องแล้ว; ยังไม่อนุมัติให้ deploy.** เป้าคือวัด Free4 20 สาย/5 ห้องที่ Singapore แบบ synthetic ภายใต้ scope ใหม่ โดยไม่แก้ Staging service ปัจจุบัน, ไม่แตะ Production/UI v12/Google/เงินจริง, และไม่ตั้ง Supabase project ที่สามหรืออัปเกรดแพ็กเกจ.

## ข้อเท็จจริงจาก read-only

- Railway **active** ยังเป็น Virginia 1/1, deployment `acdfb803-64a3-42b9-8287-c52ebd640a55`, commit `56e41aa8b6d70fc024e59d97bcad47de6a558f88`; ไม่มี pending patch. Desired metadata ของ service เดิมยังชี้ pilot Singapore 2 replicas จึงห้ามกด Redeploy อิง desired state. ไม่แตะ config หรือ deployment นี้.
- Supabase เห็นสอง project ใน Singapore. Query เฉพาะ Staging ที่อนุมัติเดิม: PostgreSQL 17.12, operator สร้าง schema ได้, prepared transactions = 0, ยังไม่มี namespace/role prefix `lg_p5p_`. ไม่ query Production, ไม่สร้าง role/schema บน managed, ไม่อ่านข้อมูลผู้เล่น. Connector ไม่ได้ยืนยัน subscription/วงเงินล่าสุด.
- เลือก **environment ทดสอบแยก** ใน Railway (service A/B อย่างละ 1 instance + runner หนึ่ง instance Singapore, ไม่เปิด public domain, no volumes/autodeploy/restart). Runner ใช้ private DNS ที่ runtime, แยก socket ไปสอง listener โดยตรง; ผลจะไม่ใช่การวัด public load balancer หรือมือถือ. [Private networking ของ Railway](https://docs.railway.com/networking/private-networking/how-it-works)
- ใช้ **Supabase Staging project เดิม** แต่จำลองแยก namespace เกม/คิว/relay/fixture identity/scope และ role ใหม่ต่อรอบ. ไม่แตะ tables ของ Staging app เดิมและ Auth จริง. เป็น isolation เชิงสิทธิ์และข้อมูล ไม่ใช่ฐานคนละเครื่อง: ใช้ connection, CPU และ I/O ร่วมกับ Staging จึงต้องจำกัด pool รันสั้น และหยุดหากเจอ pool/error spike. [Supabase Session Pooler](https://supabase.com/docs/guides/database/connecting-to-postgres#supavisor-session-mode)

## หลักฐานจาก runtime ในเครื่อง

`namespace-rehearsal.py` pin SHA-256 ของ 5 โมดูล SQL/queue/relay ของ app `ac871876e45b3885de3ee8f6719e414c5073c5b8` แล้วสร้าง **สำเนา QA ในเครื่อง** ที่ใช้ชื่อ schema/role ใหม่และ advisory-lock pair คนละคู่. ตรวจทั้งที่ lock ของคิวเดิมถูกถืออยู่จริง. ตัว writer อ่าน `game.rooms` หรือ `auth.users` เดิมไม่ได้, sentinel เดิมไม่เปลี่ยน; เล่นบน namespace ใหม่ผ่าน runtime game/lease/relay จริง, ทำ cutoff และล้าง scoped artifacts ได้. ค่าใช้จ่ายคลาวด์เพิ่ม **$0**. ผลนี้ไม่อนุญาตให้เอา `run-local.sh`/SQL fixture/roles ไป apply ที่ provider.

ทำซ้ำ: เตรียม disposable checkout เหมือน [ชุด watchdog](../P5_MULTI_WATCHDOG_TH.md) และใช้ patches ที่ระบุในนั้นครบ. จากที่เก็บเครื่องมือให้ `python3 namespace-rehearsal.py /path/to/disposable-checkout --disposable-loopback` (จะเขียนทับไฟล์เฉพาะในสำเนา QA). จาก checkout นั้นเรียก `LUCKY_QA_QUEUE_CASE=multi-watchdog LUCKY_QA_RX_MS=3 bash qa/p5-queue-int-d15/run-local.sh` ด้วย PGBIN/Node deps ตามชุดเดิม. ไม่ต้องมี config provider.

## ต้นทุนและเงื่อนไขก่อนขอเปิด

[อัตรา Railway](https://docs.railway.com/pricing#resource-pricing) $20/vCPU-เดือน, $10/GB RAM-เดือน, $0.05/GB egress. สมมติ 3 instance โควตาแต่ละตัว 1 vCPU / 0.5 GB, 30 นาทีต่อ instance และ egress 0.10 GB; คิดอัตราเดือนสั้น 28 วันเพื่อเผื่อราคาเวลา: compute **$0.0558** + egress **$0.0050** = **ประมาณ $0.061**. ไม่รวม build ที่ยังไม่ทราบ, billing lag, ต่ออายุทรัพยากร, usage/quota/plan ของบัญชี. เป็น **สมมติฐานค่าใช้จ่าย ไม่ใช่ hard cap**. ไม่แก้ [compute limit ระดับ workspace](https://docs.railway.com/pricing/cost-control#hard-limit) เพราะกระทบงานเดิม. ไม่ซื้อเครดิต/เปิด third Supabase project ([นโยบายจำนวน free projects](https://supabase.com/docs/guides/platform/billing-on-supabase)). ยังไม่ขออนุมัติงบจากตัวเลขสมมติฐานเพียงอย่างเดียว.

**HOLD** จนกว่าจะตรวจครบ:
1. สร้าง local package ที่ยืนยัน startup gates จาก manifest immutable (private environment/service IDs + commit/image + runtime SHA + budget/timestamps + fresh exact role/namespace). ตรวจ startup deny สำหรับ route public, credentials เดิม, scope หมดอายุ, DB ref ผิด, schema/ACL drift, namespace รั่วเข้า API และ advisory key ซ้ำ; synthetic token ใช้ได้เฉพาะ private QA path. Candidate deployment ยังไม่ถูกสร้าง; ห้ามรับผลจาก loopback preloader ที่ override Auth เป็น managed proof.
2. ออกแบบ removal แยกจาก process ที่วัด: deadline ก่อนสิทธิ์หมด, exact deployment IDs ของ game/runner และ readback `REMOVED`/0 instances; ถ้า DB ล่ม ตัวปิด deployment ต้องยังทำงาน; ถ้า provider API ล่ม writer ต้องหมดอายุ/หยุดเขียนเอง. ใช้ scoped database operator ที่ retire แล้ว terminate เฉพาะ role/tag และ drop เฉพาะ allowlist; ไม่ทดสอบทำลายกับ service เดิม. [Railway removal](https://docs.railway.com/deployments/deployment-actions)
3. เมื่อมี package และ budget ที่ตรวจได้ ขออนุมัติเฉพาะ scope 20/5 ใหม่. จากนั้นทำ fresh Session Pooler TLS/role/timer preflight และ teardown rehearsal ของ **scope ใหม่**, เท่านั้นจึงเล่น 4 ตาต่อห้อง. เกณฑ์รับ: 20/5, 20 committed receipts, 80 states, no awards/duplicate, 0 route/sessions/artifacts ค้าง, baseline เดิมเหมือนเดิม, บันทึกค่าใช้จ่ายจริงหรือ unknown. ไม่ข้ามไป 100 hosted / 10K / soak. 

P0–P6 คงเดิม **79.20% โค้ด / 87.35% ทดสอบ / 55.37% พร้อมจริง**. งานถัดไป: ทำ startup manifest verifier และตัวหยุด exact deployment แบบทดสอบได้ก่อน arming.

### ผลที่ยืนยัน

**Projection + legacy-lock isolation ผ่าน 3/3**: 20 สาย / 5 ห้อง / 20 receipts / 80 states ต่อรอบ; join ครบ **539–639ms**, roll p95 **253ms** (n=20 room-turns/รอบ). Writer ถูกปฏิเสธทั้ง schema เดิมและ Auth เดิม; lock เดิมยังถูกถือขณะเล่น, sentinel เดิมอยู่ครบ. Watchdog ตัด 5 session ของ worker ที่ค้างทุกรอบ; หลัง cleanup 0 scoped rows / 0 writer sessions ตัวทดสอบถอด cluster ทุกครั้ง. [ข้อมูลรวม](./RESULTS.json)

`node --test admission-review.test.cjs` ผ่าน **17/17** บนข้อมูลสมมติ รวมปฏิเสธ public route, baseline เดิม, wrong DB, legacy lock, budget ที่ยังไม่ยืนยัน และความพยายามเพิ่มเป็น 100 สาย. `admission-review.cjs` เป็นตัวประเมินข้อมูลที่รับเข้ามา ไม่ติดต่อผู้ให้บริการ, ไม่ได้ตรวจสิทธิ์หรือใช้เป็นสวิตช์ Deploy. ขั้นต่อไปคือเชื่อมตัวอ่าน proof จริงและทดสอบการ removal ที่แยกก่อนอนุมัติ.
