'use strict';
(()=>{
  function create({send,set=setTimeout,cancel=clearTimeout,now=Date.now}){
    let current=null,timer=null,checks=0,lastRequest=-Infinity,active=false,question=false;
    function next(){
      if(!current)return;
      const delay=active?1500:question||checks<4?4500:checks<7?9000:15000;
      timer=set(()=>{
        timer=null;
        if(!current)return;
        if(!active&&!question)checks++;
        lastRequest=now();
        send(current);
        next();
      },delay);
    }
    function watch(id,{working=false,waiting=false,changed=false,immediate=false}={}){
      if(current===id&&working===active&&waiting===question&&!changed&&!immediate)return;
      const different=current!==id;
      current=id;active=working;question=waiting;
      if(timer!==null)cancel(timer);
      timer=null;checks=0;
      if(!id){lastRequest=-Infinity;return;}
      if(immediate&&(different||now()-lastRequest>=250)){
        lastRequest=now();
        send(current);
      }
      next();
    }
    return {watch};
  }
  globalThis.CindyChatSync={create};
})();
