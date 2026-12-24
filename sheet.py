import sys
from PIL import Image
out,H,*fs=sys.argv[1:];H=int(H);ims=[]
for f in fs:
    m=Image.open(f);w=int(m.width*(.45 if m.width>1000 else .8));ims.append(m.crop((0,0,m.width,min(m.height,int(H*m.width/w)))).resize((w,int(min(m.height,int(H*m.width/w))*w/m.width))))
s=Image.new('RGB',(sum(i.width+8 for i in ims),H),'#f0f');x=0
for i in ims:s.paste(i,(x,0));x+=i.width+8
s.save(out,quality=75)
