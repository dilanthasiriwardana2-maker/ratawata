const cors = {
  "Access-Control-Allow-Origin": "https://ratawata.online",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Vary": "Origin",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin"
};
const categories = new Set(["local","world","politics","business","sports","gossip","weather","technology","education","entertainment"]);
const now = () => Math.floor(Date.now()/1000);
const json = (data,status=200,headers={}) => new Response(JSON.stringify(data),{status,headers:{...cors,"Content-Type":"application/json; charset=utf-8",...headers}});
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const unb64 = value => Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0));
const random = n => {const a=new Uint8Array(n);crypto.getRandomValues(a);return a};
const hex = bytes => [...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,"0")).join("");
async function digest(value){return hex(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value)))}
async function passwordHash(password,salt,iterations=150000){
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveBits"]);
 return b64(await crypto.subtle.deriveBits({name:"PBKDF2",salt:unb64(salt),iterations,hash:"SHA-256"},key,256));
}
async function verifyPassword(password,user){
 const actual=await passwordHash(password,user.password_salt,user.password_iterations);
 const a=unb64(actual),b=unb64(user.password_hash);
 if(a.length!==b.length)return false;
 let diff=0;for(let i=0;i<a.length;i++)diff|=a[i]^b[i];
 return diff===0;
}
const slugify = (title,id) => {
 const base=String(title||"puwatha").toLowerCase().normalize("NFC").replace(/[^\p{L}\p{N}]+/gu,"-").replace(/^-|-$/g,"").slice(0,72)||"puwatha";
 return base+"-"+id.slice(0,7);
};
const clean = (v,max=2000) => String(v??"").replace(/\u0000/g,"").trim().slice(0,max);
const isUrl = value => {try{const u=new URL(value);return u.protocol==="https:"&&!u.username&&!u.password}catch{return false}};
async function authenticate(request,env){
 const token=(request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"").trim();
 if(token.length<30||token.length>200)return null;
 const tokenHash=await digest(token);
 const row=await env.DB.prepare("SELECT s.token_hash,s.user_id,s.expires_at,u.username,u.display_name,u.role,u.must_change_password,u.is_active FROM cms_sessions s JOIN cms_users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND s.revoked_at IS NULL AND u.is_active=1").bind(tokenHash,now()).first();
 if(!row)return null;
 await env.DB.prepare("UPDATE cms_sessions SET last_seen_at=? WHERE token_hash=?").bind(now(),tokenHash).run();
 return {id:row.user_id,username:row.username,name:row.display_name,role:row.role,must_change_password:Boolean(row.must_change_password),tokenHash};
}
const admin = user => user?.role==="admin";
function requireRole(user,roles){return Boolean(user&&roles.includes(user.role))}
async function recordFailedLogin(env,ipHash){
 const t=now(),row=await env.DB.prepare("SELECT attempts,window_start,locked_until FROM cms_login_attempts WHERE ip_hash=?").bind(ipHash).first();
 if(row&&Number(row.locked_until)>t)return;
 const attempts=row&&t-Number(row.window_start)<900?Number(row.attempts)+1:1;
 const start=row&&t-Number(row.window_start)<900?Number(row.window_start):t;
 const lock=attempts>=6?t+900:0;
 await env.DB.prepare("INSERT INTO cms_login_attempts(ip_hash,attempts,window_start,locked_until) VALUES(?,?,?,?) ON CONFLICT(ip_hash) DO UPDATE SET attempts=excluded.attempts,window_start=excluded.window_start,locked_until=excluded.locked_until").bind(ipHash,attempts,start,lock).run();
}
async function setupAdmin(request,env){
 const body=await request.json(),provided=String(body.setup_key||""),password=String(body.password||""),editors=Array.isArray(body.editors)?body.editors.slice(0,3):[];
 if(!env.CMS_SETUP_KEY)return json({ok:false,error:"Cloudflare Worker එකේ CMS_SETUP_KEY Secret එක සකස් කර නැහැ."},503);
 if(password.length<14||password.length>128)return json({ok:false,error:"Admin මුරපදය අවම වශයෙන් අක්ෂර 14ක් විය යුතුයි."},400);
 if(editors.length!==3)return json({ok:false,error:"Editor ගිණුම් තුනේම Username සහ මුරපද ඇතුළත් කරන්න."},400);
 const expected=await digest(env.CMS_SETUP_KEY),actual=await digest(provided);
 if(expected.length!==actual.length)return json({ok:false,error:"Setup Key එක වැරදියි."},403);
 let diff=0;for(let i=0;i<expected.length;i++)diff|=expected.charCodeAt(i)^actual.charCodeAt(i);
 if(diff!==0)return json({ok:false,error:"Setup Key එක වැරදියි."},403);
 const existing=await env.DB.prepare("SELECT id FROM cms_users WHERE role='admin' LIMIT 1").first();
 if(existing)return json({ok:false,error:"Admin ගිණුම දැනටමත් සකස් කර ඇත."},409);
 const prepared=[],seen=new Set(["admin"]);
 for(const editor of editors){
  const username=clean(editor.username,48).toLowerCase(),display=clean(editor.display_name||username,100),pass=String(editor.password||"");
  if(!/^[a-z0-9._-]{3,48}$/.test(username)||seen.has(username)||pass.length<12||pass.length>128)return json({ok:false,error:"Editor Username එක වෙනස් විය යුතු අතර සෑම මුරපදයක්ම අවම අක්ෂර 12ක් විය යුතුයි."},400);
  seen.add(username);prepared.push({username,display,password:pass});
 }
 for(const username of seen){const row=await env.DB.prepare("SELECT id FROM cms_users WHERE username=? COLLATE NOCASE").bind(username).first();if(row)return json({ok:false,error:"මෙම Username එක දැනටමත් භාවිතා වෙනවා: "+username},409)}
 const t=now(),adminId=hex(random(16)),adminSalt=b64(random(16)),adminHash=await passwordHash(password,adminSalt);
 await env.DB.prepare("INSERT INTO cms_users(id,username,display_name,role,password_salt,password_hash,password_iterations,must_change_password,is_active,created_at,updated_at) VALUES(?,'admin','RataWata Administrator','admin',?,?,150000,0,1,?,?)").bind(adminId,adminSalt,adminHash,t,t).run();
 for(const editor of prepared){
  const id=hex(random(16)),salt=b64(random(16)),hash=await passwordHash(editor.password,salt);
  await env.DB.prepare("INSERT INTO cms_users(id,username,display_name,role,password_salt,password_hash,password_iterations,must_change_password,is_active,created_at,updated_at) VALUES(?,?,?,'editor',?,?,150000,1,1,?,?)").bind(id,editor.username,editor.display,salt,hash,t,t).run();
 }
 return json({ok:true,message:"Admin සහ Editor ගිණුම් හතරම සකස් කළා.",users:["admin",...prepared.map(x=>x.username)]});
}
async function setupStatus(env){
 const row=await env.DB.prepare("SELECT COUNT(*) AS n FROM cms_users WHERE role='admin'").first();
 return json({ok:true,setup_required:Number(row?.n||0)===0,setup_key_configured:Boolean(env.CMS_SETUP_KEY)});
}
async function login(request,env){
 const body=await request.json(),username=clean(body.username,80).toLowerCase(),password=String(body.password||"");
 if(!username||password.length<1||password.length>256)return json({ok:false,error:"පරිශීලක නාමය සහ මුරපදය ඇතුළත් කරන්න."},400);
 const ipHash=await digest(request.headers.get("CF-Connecting-IP")||"unknown");
 const attempts=await env.DB.prepare("SELECT locked_until FROM cms_login_attempts WHERE ip_hash=?").bind(ipHash).first();
 if(Number(attempts?.locked_until||0)>now())return json({ok:false,error:"ආරක්ෂාව සඳහා පිවිසුම තාවකාලිකව අවහිර කර ඇත. මිනිත්තු 15කින් නැවත උත්සාහ කරන්න."},429);
 const user=await env.DB.prepare("SELECT * FROM cms_users WHERE username=? COLLATE NOCASE AND is_active=1").bind(username).first();
 if(!user||!await verifyPassword(password,user)){await recordFailedLogin(env,ipHash);return json({ok:false,error:"පරිශීලක නාමය හෝ මුරපදය වැරදියි."},401)}
 await env.DB.prepare("DELETE FROM cms_login_attempts WHERE ip_hash=?").bind(ipHash).run();
 const token=b64(random(32)),tokenHash=await digest(token),created=now(),expires=created+8*60*60;
 await env.DB.prepare("INSERT INTO cms_sessions(token_hash,user_id,expires_at,created_at,last_seen_at) VALUES(?,?,?,?,?)").bind(tokenHash,user.id,expires,created,created).run();
 return json({ok:true,token,expires_at:expires,user:{id:user.id,username:user.username,name:user.display_name,role:user.role,must_change_password:Boolean(user.must_change_password)}});
}
async function changePassword(request,env,user){
 const body=await request.json(),current=String(body.current_password||""),next=String(body.new_password||"");
 if(next.length<12||next.length>128)return json({ok:false,error:"නව මුරපදය අවම වශයෙන් අක්ෂර 12ක් විය යුතුයි."},400);
 const row=await env.DB.prepare("SELECT * FROM cms_users WHERE id=?").bind(user.id).first();
 if(!row||!await verifyPassword(current,row))return json({ok:false,error:"දැනට භාවිතා කරන මුරපදය වැරදියි."},401);
 const salt=b64(random(16)),hash=await passwordHash(next,salt);
 await env.DB.prepare("UPDATE cms_users SET password_salt=?,password_hash=?,password_iterations=150000,must_change_password=0,updated_at=? WHERE id=?").bind(salt,hash,now(),user.id).run();
 await env.DB.prepare("UPDATE cms_sessions SET revoked_at=? WHERE user_id=? AND token_hash<>? AND revoked_at IS NULL").bind(now(),user.id,user.tokenHash).run();
 return json({ok:true,message:"මුරපදය යාවත්කාලීන කළා."});
}
function articleSelect(){return "SELECT a.id,a.title,a.description,a.report_text,a.category,a.source,a.source_url,a.article_url,a.published_at,a.is_breaking,a.image_url,a.tags,a.slug,a.seo_title,a.meta_description,a.image_alt,a.video_url,a.author_name,a.cms_status,a.created_by,a.updated_at,a.view_count,u.username AS editor_username FROM articles a LEFT JOIN cms_users u ON u.id=a.created_by";}
async function listArticles(env,user,url){
 const status=clean(url.searchParams.get("status")||"all",20),limit=Math.max(1,Math.min(100,Number(url.searchParams.get("limit")||50)));
 let sql=articleSelect()+" WHERE 1=1",params=[];
 if(!admin(user)){sql+=" AND (a.created_by=? OR EXISTS(SELECT 1 FROM verified_articles v WHERE v.article_id=a.id))";params.push(user.id)}
 if(status==="draft")sql+=" AND a.cms_status='draft'";
 else if(status==="published")sql+=" AND a.cms_status='published' AND EXISTS(SELECT 1 FROM verified_articles v WHERE v.article_id=a.id)";
 else if(status==="archived")sql+=" AND a.cms_status='archived'";
 sql+=" ORDER BY a.updated_at DESC,a.created_at DESC LIMIT ?";params.push(limit);
 const rows=(await env.DB.prepare(sql).bind(...params).all()).results||[];
 return json({ok:true,items:rows.map(a=>({...a,breaking:Boolean(a.is_breaking),tags:parseTags(a.tags)}))});
}
function parseTags(value){try{const a=JSON.parse(value||"[]");return Array.isArray(a)?a:[]}catch{return []}}
async function createArticle(request,env,user){
 const b=await request.json(),title=clean(b.title,240),body=clean(b.report_text,30000),category=clean(b.category,32);
 if(title.length<5||body.length<80||!categories.has(category))return json({ok:false,error:"මාතෘකාව, සම්පූර්ණ පුවත් ලිපිය සහ නිවැරදි ප්‍රවර්ගය ඇතුළත් කරන්න."},400);
 const id=hex(random(32)),slug=slugify(title,id),publishedAt=new Date().toISOString();
 const image=clean(b.image_url,1000),video=clean(b.video_url,1000);
 if(image&&!isUrl(image))return json({ok:false,error:"රූප URL එක HTTPS විය යුතුයි."},400);
 if(video&&!isUrl(video))return json({ok:false,error:"වීඩියෝ URL එක HTTPS විය යුතුයි."},400);
 const tags=Array.isArray(b.tags)?[...new Set(b.tags.map(x=>clean(x,40)).filter(Boolean))].slice(0,12):[];
 const description=clean(b.description||body,600);
 await env.DB.prepare("INSERT INTO articles(id,title,description,category,source,source_url,article_url,published_at,is_breaking,image_url,tags,created_at,report_text,slug,seo_title,meta_description,image_alt,video_url,author_name,cms_status,created_by,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
 .bind(id,title,description,category,"RataWata Editorial","https://ratawata.online/","https://ratawata.online/article/"+slug,publishedAt,b.breaking?1:0,image,JSON.stringify(tags),now(),body,slug,clean(b.seo_title||title,240),clean(b.meta_description||description,320),clean(b.image_alt,180),video,clean(b.author_name||user.name,100),"draft",user.id,now()).run();
 await env.DB.prepare("INSERT INTO cms_revisions(id,article_id,editor_id,snapshot_json,created_at) VALUES(?,?,?,?,?)").bind(hex(random(16)),id,user.id,JSON.stringify({title,description,category,report_text:body,tags,image_url:image,video_url:video}),now()).run();
 return json({ok:true,id,slug,status:"draft"});
}
async function updateArticle(request,env,user,id){
 const old=await env.DB.prepare("SELECT * FROM articles WHERE id=?").bind(id).first();
 if(!old)return json({ok:false,error:"පුවත හමු නොවීය."},404);
 if(!admin(user)&&old.created_by!==user.id)return json({ok:false,error:"මෙම පුවත සංස්කරණය කිරීමට අවසර නැහැ."},403);
 if(!admin(user)&&old.cms_status!=="draft")return json({ok:false,error:"ප්‍රකාශිත පුවතක් සංස්කරණය කළ හැක්කේ Admin හට පමණයි."},403);
 const b=await request.json(),fields={
  title:b.title===undefined?old.title:clean(b.title,240),
  description:b.description===undefined?old.description:clean(b.description,600),
  report_text:b.report_text===undefined?old.report_text:clean(b.report_text,30000),
  category:b.category===undefined?old.category:clean(b.category,32),
  image_url:b.image_url===undefined?old.image_url:clean(b.image_url,1000),
  video_url:b.video_url===undefined?old.video_url:clean(b.video_url,1000),
  seo_title:b.seo_title===undefined?old.seo_title:clean(b.seo_title,240),
  meta_description:b.meta_description===undefined?old.meta_description:clean(b.meta_description,320),
  image_alt:b.image_alt===undefined?old.image_alt:clean(b.image_alt,180),
  author_name:b.author_name===undefined?old.author_name:clean(b.author_name,100),
  is_breaking:b.breaking===undefined?old.is_breaking:(b.breaking?1:0),
  tags:b.tags===undefined?parseTags(old.tags):(Array.isArray(b.tags)?[...new Set(b.tags.map(x=>clean(x,40)).filter(Boolean))].slice(0,12):[])
 };
 if(fields.title.length<5||fields.report_text.length<80||!categories.has(fields.category))return json({ok:false,error:"මාතෘකාව, ලිපිය සහ ප්‍රවර්ගය පරීක්ෂා කරන්න."},400);
 if(fields.image_url&&!isUrl(fields.image_url))return json({ok:false,error:"රූප URL එක HTTPS විය යුතුයි."},400);
 if(fields.video_url&&!isUrl(fields.video_url))return json({ok:false,error:"වීඩියෝ URL එක HTTPS විය යුතුයි."},400);
 await env.DB.prepare("UPDATE articles SET title=?,description=?,report_text=?,category=?,image_url=?,video_url=?,seo_title=?,meta_description=?,image_alt=?,author_name=?,is_breaking=?,tags=?,updated_at=? WHERE id=?")
 .bind(fields.title,fields.description,fields.report_text,fields.category,fields.image_url,fields.video_url,fields.seo_title,fields.meta_description,fields.image_alt,fields.author_name,fields.is_breaking,JSON.stringify(fields.tags),now(),id).run();
 await env.DB.prepare("INSERT INTO cms_revisions(id,article_id,editor_id,snapshot_json,created_at) VALUES(?,?,?,?,?)").bind(hex(random(16)),id,user.id,JSON.stringify(fields),now()).run();
 return json({ok:true,id,status:old.cms_status});
}
async function publishArticle(env,user,id){
 if(!admin(user))return json({ok:false,error:"පුවතක් ප්‍රකාශයට පත් කළ හැක්කේ Admin හට පමණයි."},403);
 const a=await env.DB.prepare("SELECT id,title,report_text,slug FROM articles WHERE id=?").bind(id).first();
 if(!a)return json({ok:false,error:"පුවත හමු නොවීය."},404);
 if(!a.title||String(a.report_text||"").trim().length<80)return json({ok:false,error:"ප්‍රකාශයට පෙර සම්පූර්ණ ලිපිය අවශ්‍යයි."},409);
 await env.DB.prepare("UPDATE articles SET cms_status='published',published_at=?,updated_at=? WHERE id=?").bind(new Date().toISOString(),now(),id).run();
 await env.DB.prepare("INSERT OR REPLACE INTO verified_articles(article_id,verified_at) VALUES(?,?)").bind(id,now()).run();
 return json({ok:true,id,slug:a.slug,status:"published",url:"https://ratawata.online/article/"+a.slug});
}
async function setUser(request,env,user){
 if(!admin(user))return json({ok:false,error:"Admin අවසරය අවශ්‍යයි."},403);
 const b=await request.json(),username=clean(b.username,48).toLowerCase(),display=clean(b.display_name||username,100),password=String(b.password||"");
 if(!/^[a-z0-9._-]{3,48}$/.test(username)||password.length<12||password.length>128)return json({ok:false,error:"Username එක සහ අක්ෂර 12කට වැඩි තාවකාලික මුරපදයක් අවශ්‍යයි."},400);
 const exists=await env.DB.prepare("SELECT id FROM cms_users WHERE username=? COLLATE NOCASE").bind(username).first();
 if(exists)return json({ok:false,error:"මෙම Username එක දැනටමත් භාවිතා වෙනවා."},409);
 const id=hex(random(16)),salt=b64(random(16)),hash=await passwordHash(password,salt);
 await env.DB.prepare("INSERT INTO cms_users(id,username,display_name,role,password_salt,password_hash,password_iterations,must_change_password,is_active,created_at,updated_at) VALUES(?,?,?,'editor',?,?,150000,1,1,?,?)").bind(id,username,display,salt,hash,now(),now()).run();
 return json({ok:true,user:{id,username,display_name:display,role:"editor",must_change_password:true}});
}
async function listUsers(env,user){
 if(!admin(user))return json({ok:false,error:"Admin අවසරය අවශ්‍යයි."},403);
 const rows=(await env.DB.prepare("SELECT id,username,display_name,role,must_change_password,is_active,created_at,updated_at FROM cms_users ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END,username").all()).results||[];
 return json({ok:true,items:rows});
}
async function editUser(request,env,user,id){
 if(!admin(user))return json({ok:false,error:"Admin අවසරය අවශ්‍යයි."},403);
 const old=await env.DB.prepare("SELECT id,role FROM cms_users WHERE id=?").bind(id).first();
 if(!old)return json({ok:false,error:"User හමු නොවීය."},404);
 if(old.role==="admin"&&id!==user.id)return json({ok:false,error:"ප්‍රධාන Admin ගිණුම මෙතැනින් වෙනස් කළ නොහැක."},403);
 const b=await request.json();
 if(b.password!==undefined){
  const p=String(b.password);if(p.length<12||p.length>128)return json({ok:false,error:"මුරපදය අවම වශයෙන් අක්ෂර 12ක් විය යුතුයි."},400);
  const salt=b64(random(16)),hash=await passwordHash(p,salt);
  await env.DB.prepare("UPDATE cms_users SET password_salt=?,password_hash=?,password_iterations=150000,must_change_password=1,updated_at=? WHERE id=?").bind(salt,hash,now(),id).run();
  await env.DB.prepare("UPDATE cms_sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL").bind(now(),id).run();
 }
 if(b.is_active!==undefined)await env.DB.prepare("UPDATE cms_users SET is_active=?,updated_at=? WHERE id=?").bind(b.is_active?1:0,now(),id).run();
 return json({ok:true,id});
}
async function getAds(env){const rows=(await env.DB.prepare("SELECT slot_key,label,image_url,target_url,active,updated_at FROM ad_slots ORDER BY slot_key").all()).results||[];return json({ok:true,items:rows})}
async function saveAd(request,env,user){
 if(!admin(user))return json({ok:false,error:"Admin අවසරය අවශ්‍යයි."},403);
 const b=await request.json(),key=clean(b.slot_key,24),image=clean(b.image_url,1000),target=clean(b.target_url,1000);
 if(!["header","sidebar","article"].includes(key))return json({ok:false,error:"වලංගු දැන්වීම් ස්ථානයක් තෝරන්න."},400);
 if(image&&!isUrl(image))return json({ok:false,error:"Banner image URL එක HTTPS විය යුතුයි."},400);
 if(target&&!isUrl(target))return json({ok:false,error:"Banner click URL එක HTTPS විය යුතුයි."},400);
 await env.DB.prepare("UPDATE ad_slots SET image_url=?,target_url=?,active=?,updated_by=?,updated_at=? WHERE slot_key=?").bind(image,target,b.active?1:0,user.id,now(),key).run();
 return json({ok:true,slot_key:key});
}
async function saveMedia(request,env,user){
 const b=await request.json(),mime=clean(b.mime_type,80),name=clean(b.file_name||"image",160),data=String(b.data_base64||"").replace(/^data:[^,]+;base64,/,"").replace(/\s/g,"");
 if(!["image/jpeg","image/png","image/webp","image/gif"].includes(mime))return json({ok:false,error:"JPEG, PNG, WebP හෝ GIF පින්තූර පමණක්."},400);
 if(!data||data.length>1400000||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))return json({ok:false,error:"පින්තූරය 1 MBට අඩු විය යුතුයි."},413);
 const id=hex(random(16)),size=Math.floor(data.length*3/4);
 await env.DB.prepare("INSERT INTO cms_media(id,mime_type,file_name,data_base64,file_size,created_by,created_at) VALUES(?,?,?,?,?,?,?)").bind(id,mime,name,data,size,user.id,now()).run();
 return json({ok:true,id,url:"https://ratawata-cms-api.dilanthasiriwardana2.workers.dev/api/media/"+id});
}
async function mediaResponse(env,id){
 if(!/^[a-f0-9]{32}$/.test(id))return new Response("Not found",{status:404});
 const row=await env.DB.prepare("SELECT mime_type,data_base64 FROM cms_media WHERE id=?").bind(id).first();
 if(!row)return new Response("Not found",{status:404});
 const raw=atob(row.data_base64),bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
 return new Response(bytes,{headers:{"Content-Type":row.mime_type,"Cache-Control":"public, max-age=31536000, immutable","X-Content-Type-Options":"nosniff","Access-Control-Allow-Origin":"*"}});
}
async function publicArticle(env,slug){
 const a=await env.DB.prepare(articleSelect()+" JOIN verified_articles v ON v.article_id=a.id WHERE (a.slug=? OR a.id=?) AND a.cms_status='published'").bind(slug,slug).first();
 if(!a)return json({ok:false,error:"පුවත හමු නොවීය."},404);
 await env.DB.prepare("UPDATE articles SET view_count=view_count+1 WHERE id=?").bind(a.id).run();
 return json({ok:true,item:{...a,image:a.image_url||"",category_si:({local:"දේශීය",world:"ලෝක",politics:"දේශපාලන",business:"ව්‍යාපාර",sports:"ක්‍රීඩා",gossip:"ගොසිප්",weather:"කාලගුණය",technology:"තාක්ෂණය",education:"අධ්‍යාපනය",entertainment:"විනෝදාස්වාද"})[a.category]||"පුවත්",breaking:Boolean(a.is_breaking),tags:parseTags(a.tags)}});
}
async function publicSitemap(env){
 const rows=(await env.DB.prepare("SELECT a.id,a.slug,a.published_at FROM articles a JOIN verified_articles v ON v.article_id=a.id WHERE a.cms_status='published' ORDER BY a.published_at DESC LIMIT 5000").all()).results||[];
 const urls=['<url><loc>https://ratawata.online/</loc></url>',...['about/','privacy/','contact/','editorial-policy/','corrections/','advertise/','terms/'].map(path=>'<url><loc>https://ratawata.online/'+path+'</loc></url>'),...rows.map(a=>{const key=a.slug||a.id;return '<url><loc>https://ratawata.online/?article='+encodeURIComponent(key)+'</loc><lastmod>'+new Date(a.published_at).toISOString()+'</lastmod></url>'})];
 const xml='<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+urls.join("")+'</urlset>';
 return new Response(xml,{headers:{"Content-Type":"application/xml; charset=utf-8","Cache-Control":"public, max-age=1800","X-Content-Type-Options":"nosniff"}});
}
export default {
 async fetch(request,env){
  const url=new URL(request.url),path=url.pathname;
  if(request.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
  try{
   if(path==="/api/health")return json({ok:true,service:"RataWata CMS API",release:"cms-1",database:"connected"});
   if(path==="/api/auth/status"&&request.method==="GET")return await setupStatus(env);
   if(path==="/api/auth/setup"&&request.method==="POST")return await setupAdmin(request,env);
   if(path==="/api/auth/login"&&request.method==="POST")return await login(request,env);
   if(path.startsWith("/api/media/")&&request.method==="GET")return await mediaResponse(env,path.split("/").pop());
   if(path==="/api/public/sitemap.xml"&&request.method==="GET")return await publicSitemap(env);
   if(path==="/api/public/ads"&&request.method==="GET")return await getAds(env);
   if(path==="/api/public/article"&&request.method==="GET")return await publicArticle(env,clean(url.searchParams.get("slug"),120));
   const user=await authenticate(request,env);
   if(!user)return json({ok:false,error:"පිවිසුම අවශ්‍යයි."},401);
   if(path==="/api/auth/me"&&request.method==="GET")return json({ok:true,user});
   if(path==="/api/auth/logout"&&request.method==="POST"){await env.DB.prepare("UPDATE cms_sessions SET revoked_at=? WHERE token_hash=?").bind(now(),user.tokenHash).run();return json({ok:true})}
   if(path==="/api/auth/password"&&request.method==="POST")return await changePassword(request,env,user);
   if(user.must_change_password&&path!=="/api/auth/password")return json({ok:false,error:"ඉදිරියට යාමට පෙර මුරපදය වෙනස් කරන්න.",code:"PASSWORD_CHANGE_REQUIRED"},403);
   if(path==="/api/cms/articles"&&request.method==="GET")return await listArticles(env,user,url);
   if(path==="/api/cms/articles"&&request.method==="POST")return await createArticle(request,env,user);
   if(path==="/api/cms/media"&&request.method==="POST")return await saveMedia(request,env,user);
   if(path==="/api/cms/users"&&request.method==="GET")return await listUsers(env,user);
   if(path==="/api/cms/users"&&request.method==="POST")return await setUser(request,env,user);
   if(path==="/api/cms/ads"&&request.method==="GET")return admin(user)?await getAds(env):json({ok:false,error:"Admin අවසරය අවශ්‍යයි."},403);
   if(path==="/api/cms/ads"&&request.method==="POST")return await saveAd(request,env,user);
   const publish=path.match(/^\/api\/cms\/articles\/([a-f0-9]{64})\/publish$/);
   if(publish&&request.method==="POST")return await publishArticle(env,user,publish[1]);
   const unpublish=path.match(/^\/api\/cms\/articles\/([a-f0-9]{64})\/unpublish$/);
   if(unpublish&&request.method==="POST"){
    if(!admin(user))return json({ok:false,error:"Admin අවසරය අවශ්‍යයි."},403);
    await env.DB.prepare("DELETE FROM verified_articles WHERE article_id=?").bind(unpublish[1]).run();
    await env.DB.prepare("UPDATE articles SET cms_status='draft',updated_at=? WHERE id=?").bind(now(),unpublish[1]).run();
    return json({ok:true,status:"draft"});
   }
   const userMatch=path.match(/^\/api\/cms\/users\/([a-f0-9]{32})$/);
   if(userMatch&&request.method==="PATCH")return await editUser(request,env,user,userMatch[1]);
   if(userMatch&&request.method==="DELETE"){
    if(!admin(user))return json({ok:false,error:"Admin අවසරය අවශ්‍යයි."},403);
    const id=userMatch[1],target=await env.DB.prepare("SELECT role FROM cms_users WHERE id=?").bind(id).first();
    if(!target||target.role==="admin"||id===user.id)return json({ok:false,error:"මෙම ගිණුම මකා දැමිය නොහැක."},400);
    await env.DB.prepare("UPDATE cms_users SET is_active=0,updated_at=? WHERE id=?").bind(now(),id).run();
    await env.DB.prepare("UPDATE cms_sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL").bind(now(),id).run();
    return json({ok:true});
   }
   const article=path.match(/^\/api\/cms\/articles\/([a-f0-9]{64})$/);
   if(article&&request.method==="PATCH")return await updateArticle(request,env,user,article[1]);
   if(article&&request.method==="DELETE"){
    const id=article[1],old=await env.DB.prepare("SELECT created_by,cms_status FROM articles WHERE id=?").bind(id).first();
    if(!old)return json({ok:false,error:"පුවත හමු නොවීය."},404);
    if(!admin(user)&&(old.created_by!==user.id||old.cms_status!=="draft"))return json({ok:false,error:"මෙම පුවත මකා දැමීමට අවසර නැහැ."},403);
    if(old.cms_status==="published"&&!admin(user))return json({ok:false,error:"ප්‍රකාශිත පුවතක් මකා දැමිය හැක්කේ Admin හට පමණයි."},403);
    await env.DB.prepare("DELETE FROM verified_articles WHERE article_id=?").bind(id).run();
    await env.DB.prepare("DELETE FROM editorial_queue WHERE article_id=?").bind(id).run();
    await env.DB.prepare("DELETE FROM articles WHERE id=?").bind(id).run();
    return json({ok:true});
   }
   return json({ok:false,error:"Not found"},404);
  }catch(error){
   console.error("RataWata CMS error",String(error).slice(0,400));
   return json({ok:false,error:"සේවාදායක දෝෂයක් ඇති වුණා. නැවත උත්සාහ කරන්න."},500);
  }
 }
};