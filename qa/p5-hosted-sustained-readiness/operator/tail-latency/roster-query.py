"""Install single-pass previously verified read-only query in local candidate."""
from pathlib import Path
import shutil,sys
root=Path(sys.argv[1])/'backend/supabase'
shutil.copyfile(Path(__file__).parent/'roster-query.cjs',root/'roster-query.cjs')
p=root/'resume-lookup.cjs';s=p.read_text()
a=s.index('const SQL=');b=s.index('function makeResumeLookup',a)
p.write_text(s[:a]+"const {SQL}=require('./roster-query.cjs');\n"+s[b:])
