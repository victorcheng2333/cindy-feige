// A sandboxed page: it has no extension powers and an origin of its own. It becomes the report it is given.
'use strict';
addEventListener('message',function take(event){
  if(event.source!==parent||typeof event.data?.html!=='string')return;
  removeEventListener('message',take);
  // Such an origin has no storage; reports that remember a setting would stop at the first use of it.
  for(const name of ['localStorage','sessionStorage']){
    const kept=new Map();
    Object.defineProperty(window,name,{configurable:true,value:{
      getItem:key=>kept.get(String(key))??null,setItem:(key,value)=>{kept.set(String(key),String(value));},removeItem:key=>{kept.delete(String(key));},
      clear:()=>kept.clear(),key:index=>[...kept.keys()][index]??null,get length(){return kept.size;},
    }});
  }
  document.open();document.write(event.data.html);document.close();
  // A link to a website opens beside the report instead of replacing it.
  document.addEventListener('click',click=>{
    const link=click.target instanceof Element&&click.target.closest('a[href]');
    if(link&&/^https?:$/.test(link.protocol)){link.target='_blank';link.rel='noopener noreferrer';}
  },true);
});
