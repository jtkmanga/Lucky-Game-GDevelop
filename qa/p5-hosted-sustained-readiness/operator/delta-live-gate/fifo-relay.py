"""Serve the oldest queued turn first; preserve all existing lease and actor checks."""
from pathlib import Path
import sys
p=Path(sys.argv[1])/'backend/railway/roll-mailbox.cjs';s=p.read_text()
a='ORDER BY m.room_id LIMIT 16'
assert s.count(a)==1
p.write_text(s.replace(a,'ORDER BY m.queued_at, m.room_id LIMIT 16'))
