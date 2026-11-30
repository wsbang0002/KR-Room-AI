import {admin,endpoint,HttpError} from '../lib/security.js';
import {clearSearchSession,issueSearchSession,readSearchSession,sameOriginRequest} from '../lib/search-session.js';
import {activatePresentationPin,isPresentationPin,verifyPresentationPin} from '../lib/presentation-pin.js';

function sessionInfo(expiresAt,canCollect){
 return {authenticated:true,expiresAt,...(canCollect?{}:{canCollect:false})};
}

const get=endpoint('GET',req=>{
 const session=readSearchSession(req,process.env);
 return session?sessionInfo(session.expiresAt,session.canCollect):{authenticated:false};
});

function checkOrigin(req){
 if(!sameOriginRequest(req,process.env))throw new HttpError(403,'사이트에서 다시 시도해 주세요.');
}

function credential(req){
 const value=req.headers?.authorization;
 if(typeof value!=='string'||!value.startsWith('Bearer '))throw new HttpError(401,'로그인 키를 확인해 주세요.');
 return value.slice(7);
}

const login=endpoint('POST',async(req,res)=>{
 checkOrigin(req);
 const key=credential(req);
 const presentation=isPresentationPin(key);
 let deadline=null;
 if(presentation){
  deadline=await verifyPresentationPin(key,req,process.env);
  if(deadline===null)throw new HttpError(401,'로그인 키를 확인해 주세요.');
 }else{
  try{admin(req);}catch{throw new HttpError(401,'로그인 키를 확인해 주세요.');}
 }
 const session=issueSearchSession(process.env,Date.now(),deadline);
 if(!session)throw new HttpError(401,'로그인 키를 확인해 주세요.');
 res.setHeader('Set-Cookie',session.cookie);
 return sessionInfo(session.expiresAt,!presentation);
});

const activate=endpoint('PUT',req=>{
 checkOrigin(req);
 credential(req);
 admin(req);
 if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))throw new HttpError(415,'JSON 형식으로 요청해 주세요.');
 return activatePresentationPin(req.body?.pin,process.env);
});

const logout=endpoint('DELETE',(req,res)=>{
 checkOrigin(req);
 res.setHeader('Set-Cookie',clearSearchSession(process.env));
 return {authenticated:false};
});

export default function session(req,res){
 if(req.method==='POST')return login(req,res);
 if(req.method==='PUT')return activate(req,res);
 if(req.method==='DELETE')return logout(req,res);
 res.setHeader('Allow','GET, POST, PUT, DELETE');
 return get(req,res);
}
