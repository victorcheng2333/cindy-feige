'use strict';
// The side panel only shows chats: they run in the extension's background (chat-service.js), so a
// question keeps going when the panel closes or another tab comes forward. Page text is read only
// after Send, never on tab selection or panel open.
(async()=>{
  const $=id=>document.getElementById(id),U=globalThis.CindyUI;
  globalThis.CindyComposerInput.create($('question'),{onRemove:(id,how)=>removeQuote(id,how),onRestore:chip=>restoreQuote(chip),
    onTitled:()=>{paintCount();scheduleDraft();},steady:()=>!!delayedSend});
  $('question').disabled=true;
  // Lucide outlines, the icon set of the Cindy app.
  const paths={
    download:['M12 15V3','M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4','m7 10 5 5 5-5'],
    doc:['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z','M14 2v6h6'],
    eye:['M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z','M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0'],
    stats:['M4 19V9','M10 19V4','M16 19v-6','M22 19V7'],
    file:['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z','M14 2v6h6','m9 12-2 2 2 2','m15 12 2 2-2 2'],
    pen:['M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7','M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z'],
    languages:['m5 8 6 6','m4 14 6-6 2-3','M2 5h12','M7 2h1','m22 22-5-10-5 10','M14 18h6'],
    globe:['M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20','M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20','M2 12h20'],
    up:['m5 12 7-7 7 7','M12 19V5'],down:['m6 9 6 6 6-6'],switchProject:['m7 9 5-5 5 5','m7 15 5 5 5-5'],check:['M20 6 9 17l-5-5'],
    copy:['M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2','M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'],
    external:['M15 3h6v6','M10 14 21 3','M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
    list:['M3 12h.01','M3 18h.01','M3 6h.01','M8 12h13','M8 18h13','M8 6h13'],
    gear:['M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z','M12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6'],back:['m15 18-6-6 6-6'],loader:['M21 12a9 9 0 1 1-6.219-8.56'],
    sparkle:['M9.94 15.5A2 2 0 0 0 8.5 14.06l-6.13-1.58a.5.5 0 0 1 0-.96L8.5 9.94A2 2 0 0 0 9.94 8.5l1.58-6.13a.5.5 0 0 1 .96 0L14.06 8.5A2 2 0 0 0 15.5 9.94l6.13 1.58a.5.5 0 0 1 0 .96L15.5 14.06a2 2 0 0 0-1.44 1.44l-1.58 6.13a.5.5 0 0 1-.96 0z'],
    help:['M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20','M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3','M12 17h.01'],
    history:['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8','M3 3v5h5','M12 7v5l4 2'],
    x:['M18 6 6 18','m6 6 12 12'],plus:['M5 12h14','M12 5v14'],
    trash:['M3 6h18','M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6','M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2'],
    refresh:['M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8','M21 3v5h-5','M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16','M8 16H3v5'],
    messageSquarePlus:['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z','M12 7v6','M9 10h6'],
    messageSquareQuote:['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z','M8 12a2 2 0 0 0 2-2V8H8','M14 12a2 2 0 0 0 2-2V8h-2'],
    arrowDown:['M12 5v14','m19 12-7 7-7-7'],
    window:['M2 6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z','M2 10h20'],
    shield:['M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z'],
    zap:['M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z'],
    clock:['M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20','M12 6v6l4 2'],
    folder:['M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z'],
    chat:['M7.9 20A9 9 0 1 0 4 16.1L2 22Z'],
    unlock:['M7 11V7a5 5 0 0 1 9.9-1','M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z'],
    image:['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2','M9 7a2 2 0 1 0 0 4 2 2 0 1 0 0-4','m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21'],
    camera:['M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z','M12 10a3 3 0 1 0 0 6 3 3 0 1 0 0-6'],
  };
  function icon(name,size=16,stroke=1.75){
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
    for(const [k,v] of Object.entries({viewBox:'0 0 24 24',width:size,height:size,fill:'none',stroke:'currentColor','stroke-width':stroke,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(k,v);
    for(const d of paths[name]){const p=document.createElementNS(ns,'path');p.setAttribute('d',d);svg.append(p);}
    return svg;
  }
  const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  const iconButton=(cls,name,label,size=16)=>{const b=el('button',cls);b.type='button';b.title=label;b.setAttribute('aria-label',label);b.append(icon(name,size));return b;};
  const en={project:'Project',noProject:'Chats',chatOrProject:'Chat or select project',projectsHeading:'Projects',searchProjects:'Search projects',noProjectMatch:'No matching projects.',projectHint:'Runs in this project folder and can use its files',projectLabel:'Project: {{name}}',projectsLoading:'Loading projects…',projectsRetry:'Try again',projectNextTurn:'The new project applies from the next question.',defaultModel:'Default model',chooseModel:'Choose model',newChat:'New chat',history:'Chats',continueInCindy:'Continue in Cindy',opening:'Opening in Cindy…',settings:'Settings',back:'Back',target:'Translate to',webMode:'Display',bilingual:'Bilingual',translationOnly:'Translation only',autoSite:'Translate this site automatically',autoSiteHint:'Applies to {{site}}',selectionButton:'Show Cindy button when selecting text',autoVideo:'Turn on subtitles automatically for videos',translationModel:'Model for translation and subtitles',translationModelHint:'Used for page translation and video subtitles',translationDefault:'Follow Cindy',translationSaved:'Saved. New translations use this model.',stagePreparing:'Preparing…',stageQueued:'Waiting for the model…',stageSending:'Sending…',stageModel:'Thinking…',changeInCindy:'Change in Cindy',panelTabs:'Sidebar tabs',tabGroup:'Group here',tabBehind:'Background tabs',tabSeparate:'Separate window',tabHereHint:'Tabs open in the background. New groups start expanded. If you collapse a group, it stays collapsed as tabs join.',tabBehindHint:'New pages open in this window without joining a group.',tabSeparateHint:'New pages open in Cindy’s separate background window.',tabGroups:'Use a green “Cindy” label',tabGroupsHint:'Requires tab group access. Click the label to collapse or expand the group.',tabWindowGroups:'Group pages in Cindy’s window',tabWindowHint:'Mark tabs opened by background tasks with the green Cindy group.',agentWindow:'Browser window for Cindy tasks',agentWindowDock:'Keep in the {{dock}}',agentWindowDesk:'Keep on the desktop',agentWindowDockHintMac:'Waits in the Dock. For a screenshot it opens behind your other windows, and goes back when the task stops.',agentWindowDockHint:'Waits in the taskbar and shows briefly for a screenshot.',agentWindowDeskHint:'Opens without taking the focus and stays on the desktop, where you last put it. It is never put away for you.',dockMac:'Dock',dockOther:'taskbar',groupDenied:'Chrome didn’t grant tab group access. Your tab placement is unchanged.',
    ask:'Ask about this page…',askAny:'Ask Cindy anything…',emptyTitle:'Ask about this page',emptyTitleAny:'What can I help with?',emptyBody:'Cindy reads the page you are viewing when you send.',emptyBodyAny:'No webpage is attached. Ask anything.',
    suggest:{article:['Summarize this page','List the key points','Explain the hard parts in simple words'],video:['Summarize this video','List the main points in order','What are the key takeaways?'],code:['Summarize this page','Explain the key concepts and how to use them','Show an example'],pdf:['Summarize this PDF','List the key findings','How is this document organized?']},
    privacy:'Page text is sent to your AI when you send.',partial:'Only part of this page was read.',tabMoved:'An added tab has moved to another page, so it was left out.',screenshot:'Screenshot this page',screenshotHint:'Send what you see on the page with your question',removeShot:'Remove screenshot',shotLabel:'Page screenshot',shotFailed:'Could not take a screenshot of this page. Make sure it is showing in the current window.',shotDropped:'The screenshot was left out: it shows another page, or this Cindy cannot take pictures yet.',withShot:'With a screenshot',addToChat:'Add to chat',pageQuote:'Selected on the page. It goes when you clear the selection.',quotesMax:'A question takes up to 8 quotes.',quotesCut:'The quotes were long, so some were shortened when sent.',shortcutHint:'Press {{keys}} anytime to open or close Cindy.',addImage:'Add image',addImageHint:'Send a picture from your computer with your question',imageLabel:'Image',removeImage:'Remove image',withImage:'With an image',imageFailed:'This picture could not be added. Use a PNG, JPEG, WebP or GIF image.',imagesMax:'Up to 3 pictures per question: the rest were left out.',imagesLimit:'Up to 3 pictures per question',imagesOne:'Only the first picture went with this question: update Cindy to send several at once.',imageDropped:'The picture was left out: update Cindy Chrome in Cindy to send pictures.',dropImage:'Drop to add the picture',queueFull:'Up to 5 questions can wait. Send this one after an answer finishes.',pageSlow:'The page did not respond in time, so its text was not sent with this question.',noText:'This page has no readable text; Cindy looks at the page itself.',upgrade:'Update Cindy Chrome in Cindy to use webpage chat.',stopped:'Stopped',stopping:'Stopping…',permissionLimited:'Cindy ran this answer with auto-review: the plugin\'s AI settings in Cindy do not allow full access.',ranReviewed:'Ran with auto-review',ranAsking:'Ran asking you step by step',permissionAsking:'Cindy ran this answer with its default permission, asking you before steps with consequences: the plugin\'s AI settings in Cindy do not allow the chosen one, or you did not allow it there.',permissionUnasked:'Cindy could not ask you for the chosen permission this time (another request may be open, or Cindy was busy), so this answer ran with its default permission, asking you before steps with consequences. Your next question tries again.',permissionRetryInCindy:'An earlier request for the chosen permission did not finish, so this answer ran with Cindy\'s default permission, asking you before steps with consequences. Open this chat in Cindy to ask for it again there.',stageReconnecting:'Picking the answer up again…',stopUnconfirmed:'Stopped waiting, but Cindy did not confirm the stop: the step under way may still have taken effect. Check the page.',unfinished:'Not finished',resume:'Finish the rest',resumeAsk:'Finish what is left of my last request.',widenTitle:'To go on, Cindy needs to work on {{site}}.',widenHint:'Only for this chat. You can take it back any time.',widenAllow:'Allow and continue',widenDecline:'Not now',widenAsk:'I allowed this chat to work on {{site}}. Go on with the task.',widenAllowed:'Allowed on {{site}}',widenDeclined:'Not allowed on {{site}}; what was done is kept',scopeSite:'Also works on {{site}}',inCindy:'In Cindy',inCindyOpen:'Open in Cindy',scopeStopped:'The site was taken back, so this answer was stopped.',scopeRemove:'Stop working on {{site}} in this chat',queuePaused:{stopped:'Stopped: the questions below wait until you go on.',failed:'The last question did not finish: the questions below wait until you go on.',restored:'Cindy Chrome restarted: the questions below were kept and wait for you.',pageChanged:'The page changed: the questions below were asked about the page before.'},queueResume:'Go on',queueResumeHere:'Ask about this page',queueFor:'About: {{title}}',queueImagesLost:'Pictures not kept',send:'Send',stop:'Stop',thinking:'Reading the page…',copy:'Copy',copied:'Copied',bubbleColor:'My message bubble',bubbleFollow:'Same as Cindy',bubbleCustom:'Custom colour',bubbleNames:{default:'Default',peach:'Peach',yellow:'Yellow',sage:'Sage',blue:'Blue',lavender:'Lavender',red:'Red'},fontSize:'Font size',fontSizeSmaller:'Decrease font size',fontSizeLarger:'Increase font size',fontSizeReset:'Reset to default',truncated:'This answer is too long to show in full. Continue in Cindy to read the rest.',waitingInCindy:'Cindy is waiting for your OK before it goes on.',regenerate:'Regenerate',removeQuote:'Remove quote',historyEmpty:'No chats yet.',deleteChat:'Delete chat',deletedChat:'Deleted “{{title}}”',undo:'Undo',answering:'Answering…',noTask:'Ask something first, then continue in Cindy.',openFailed:'Could not open this chat in Cindy. Check that Cindy is running.',justNow:'just now',chatFailed:'Cindy ran into a problem answering this question. Try again or pick another model.',
    queueSend:'Send after this answer',steerSend:'Add to the answer being written',askMore:'Ask a follow-up…',attach:'Add',addTabs:'Add tabs',addTabsHint:'Use other open pages in this question',prompts:'Quick prompts',actReview:'Auto',actReviewHint:'An AI model approves actions, which may take extra time; you confirm when needed.',actFull:'Full',actFullHint:'Routine actions are allowed directly, including files outside the workspace and network commands.',actLabel:'Permission: {{mode}}',modeNextTurn:'The answer under way keeps its permission; the new one applies from your next question.',promptsHint:'Type / in the box to open these',noTabs:'No other webpages are open in this window.',tabsLimit:'Up to 3 tabs',removeTab:'Remove tab',queued:'Queued',removeQueued:'Remove from queue',edit:'Edit and resend',toBottom:'Jump to bottom',working:'Working…',worked:'Worked {{duration}}',stepCount:'{{n}} steps',stepOne:'1 step',waitingUser:'Cindy needs your OK before it goes on.',waitingStep:'Cindy needs your OK for this step: {{step}}',askTitle:{command:'Cindy wants to run a command','file-read':'Cindy wants to read files','file-write':'Cindy wants to change files',browser:'Cindy wants to take a step in the browser',plugin:'Cindy wants to use {{tool}}',tool:'Cindy wants to use {{tool}}'},questionTitle:'Cindy has a question for you',planTitle:'Cindy wants to start on this plan',deny:'Deny',allow:'Allow',allowInCindy:'Allow in Cindy',approveTitle:'Cindy needs your OK for this step',approveHint:'Allowing lets Cindy take this one step once, within two minutes.',approveAllow:'Allow this step',approveDeny:'Not now',approvedAsk:'I allow this step: {{step}}. Take it once, then continue.',approveKinds:{submit:'Submit',action:'Click',edit:'Change',choose:'Choose'},approveAfter:'Allow it now and it runs once this answer ends.',approveQueued:'Allowed: it runs once this answer ends.',approveAllowed:'Allowed',askedOn:'On {{page}}',readTranscript:'Read the video captions',allowOnce:'Allow once',handleInCindy:'Open in Cindy',submitAnswer:'Send answer',answerPlaceholder:'Or write your own answer',answeringNow:'Sending…',answeredNote:'Sent. Cindy carries on.',allowHint:'Confirm once more in the Cindy window that opened.',allowCancelled:'You cancelled in Cindy. This step is still waiting for you.',allowElsewhere:'This step has to be handled in Cindy.',allowBusy:'Cindy already has a confirmation open, or you just cancelled this one. Try again in a moment.',planCut:'The plan is longer than shown here.',searchChats:'Search chats',noChatMatch:'No matching chats.',reviewInCindy:'Review in Cindy',
    verbs:{search:'Searched',fetch:'Opened',run:'Ran',read:'Read',find:'Looked for',edit:'Edited',browse:'Browser',agent:'Delegated',tool:'Used',page:'Read page',click:'Clicked',type:'Typed in',key:'Pressed',choose:'Chose',hover:'Pointed at',drag:'Dragged',scroll:'Scrolled',open:'Opened',tabs:'Checked tabs',shot:'Took a screenshot',wait:'Waited for',close:'Closed',upload:'Uploaded'},thought:'Thought for {{duration}}',thoughtBrief:'Thought',moreSteps:'{{n}} more steps',workOverview:'{{n}} steps',workFailed:'{{n}} failed',stepStates:{running:'In progress',done:'Done',failed:'Failed',skipped:'Not run',waiting:'Asked for your OK',unknown:'Outcome not confirmed'},stepErrors:{CONFIRMATION_REQUIRED:'Needs you to do it on the page',STEP_HALTED:'Pressed, but it turned into a step with consequences before the click, so the click was not sent; the page may have reacted to the press',REVIEW_REQUIRED:'Sent to Cindy\'s review first',PAGE_LEASE_FORBIDDEN:'Not available in the side panel',PAGE_LEASE_ENDED:'The page is no longer lent to Cindy',PAGE_LEASE_TAB_GONE:'The tab was closed',TAB_CLOSED:'The tab was closed',PAGE_OUT_OF_SCOPE:'Outside this site',CONTENT_NOT_READY:'The page content did not show up in time',PAGE_LOAD_TIMEOUT:'The page did not finish loading in time',STALE_REF:'The page changed; it is read again',PAGE_CHANGED:'The page changed; it is read again',ELEMENT_NOT_FOUND:'Not found on the page',ELEMENT_NOT_VISIBLE:'Not visible on the page',ELEMENT_DISABLED:'That control is turned off',SESSION_CHANGED:'The browser connection changed',TAB_ACCESS_FAILED:'Cindy cannot reach this page',PAGE_ACCESS:'Cindy cannot reach this page',PAGE_LEASE_TAB_UNREADABLE:'Cindy cannot read this page',SCREENSHOT_TIMEOUT:'Chrome did not take the screenshot in time',TAB_NOT_VISIBLE:'The tab is not showing, so no screenshot',WAIT_TIMEOUT:'Waited, and it did not happen in time',STOPPED:'You stopped Cindy on the page',INVALID_ELEMENT:'That element cannot take this step',OPTION_NOT_FOUND:'That option is not in the list',PAGE_OPERATION_FAILED:'The step was cut short; the page is checked again',SNAPSHOT_SUPERSEDED:'The page changed; it is read again',USER_WINDOW:'It would change the window you are using, so it was not done',EXTENSION_TIMEOUT:'The Chrome extension did not answer in time',REDIRECT_BLOCKED:'The page went to a site that is not allowed'},stepFailed:'This step did not work',today:'Today',yesterday:'Yesterday',earlier:'Earlier',withTabs:'{{n}} more tabs',
    updateManual:'Extension v{{version}} did not load. When tasks finish, reload Cindy on the browser’s extensions page.',updateReady:'Extension v{{version}} is ready. Close the side panel to update when work finishes. Idle panels on other tabs can update automatically.',imageNotSent:'The picture could not be added. Your question is still here. Add another picture or send again without it.',draftLabel:'Draft',reconnecting:'Reconnecting to Cindy… Your question has not been sent.',myPrompts:'My prompts',builtinPrompts:'Built-in',noPromptMatch:'No matching prompt. Keep typing to ask it as is.',promptsSetting:'Quick prompts',promptsSettingHint:'Type / in the box to use them',promptName:'Name',promptText:'What Cindy should do',addPrompt:'Add',deletePrompt:'Delete prompt',
    builtins:[['Summarize','Summarize this page in a few short paragraphs.'],['Key points','List the key points of this page as bullets.'],['Explain simply','Explain the hard parts of this page in simple words.'],['Translate','Translate the main content of this page into Chinese, keeping its structure.'],['Action items','List the action items and decisions on this page, with who and when if stated.'],['Extract data','Extract the main data on this page into a table.']]};
  const zh={project:'项目',noProject:'对话',chatOrProject:'对话或选择项目',projectsHeading:'项目',searchProjects:'搜索项目',noProjectMatch:'没有匹配的项目。',projectHint:'在这个项目文件夹里运行，可以使用项目里的文件',projectLabel:'项目：{{name}}',projectsLoading:'正在读取项目…',projectsRetry:'重试',projectNextTurn:'新项目从下一个问题开始生效。',defaultModel:'默认模型',chooseModel:'选择模型',newChat:'新聊天',history:'历史对话',continueInCindy:'在 Cindy 中继续',opening:'正在 Cindy 中打开…',settings:'设置',back:'返回',target:'翻译为',webMode:'显示方式',bilingual:'双语',translationOnly:'仅译文',autoSite:'此网站自动翻译',autoSiteHint:'适用于 {{site}}',selectionButton:'选中文字时显示 Cindy 按钮',autoVideo:'打开视频时自动开启字幕',translationModel:'翻译和字幕使用的模型',translationModelHint:'网页翻译和视频字幕都用它',translationDefault:'跟随 Cindy',translationSaved:'已保存，之后的翻译使用这个模型。',stagePreparing:'正在准备…',stageQueued:'正在等待模型…',stageSending:'正在发送…',stageModel:'正在思考…',changeInCindy:'在 Cindy 中更改',panelTabs:'侧栏新开的标签页',tabGroup:'当前窗口分组',tabBehind:'当前窗口不分组',tabSeparate:'独立窗口',tabHereHint:'新页在后台打开。新组默认展开，手动收起后再加页也会保持收起。',tabBehindHint:'在当前窗口后台打开，不加入标签组。',tabSeparateHint:'在 Cindy 的独立后台窗口打开，与你的标签页分开。',tabGroups:'用绿色标记「Cindy」标签组',tabGroupsHint:'需标签组权限。点击组名可收起或展开。',tabWindowGroups:'给独立窗口的标签页分组',tabWindowHint:'用绿色「Cindy」标签组标出 Cindy 后台任务打开的页面。',agentWindow:'Cindy 任务的浏览器窗口',agentWindowDock:'收在{{dock}}',agentWindowDesk:'留在桌面',agentWindowDockHintMac:'不用时收在程序坞。需要截图时在其他窗口后面打开，任务停下后收回。',agentWindowDockHint:'不用时收在任务栏，截图时短暂显示。',agentWindowDeskHint:'打开时不抢焦点，留在桌面上你上次摆放的位置，不会自动收起。',dockMac:'程序坞',dockOther:'任务栏',groupDenied:'Chrome 未授予标签组权限，标签页打开方式保持不变。',
    ask:'问问当前网页…',askAny:'问 Cindy 任何问题…',emptyTitle:'问问这个网页',emptyTitleAny:'有什么可以帮你？',emptyBody:'发送时，Cindy 会读取你正在看的网页。',emptyBodyAny:'这次没有附带网页，直接提问即可。',
    suggest:{article:['总结这个网页','列出关键要点','用简单的话解释难懂的部分'],video:['总结这个视频','按顺序列出主要内容','有哪些关键结论？'],code:['总结这个页面','解释关键概念和用法','给一个示例'],pdf:['总结这份 PDF','列出关键结论','这份文档的结构是怎样的？']},
    privacy:'发送时会把网页文字交给你配置的 AI。',partial:'本次只读取了部分网页内容。',tabMoved:'有一个添加的标签页已经换了网页，这次没有带上它。',screenshot:'截取当前页面',screenshotHint:'把你现在看到的页面画面一起发给 Cindy',removeShot:'去掉截图',shotLabel:'页面截图',shotFailed:'没能截取这个页面，请确认它正显示在当前窗口里。',shotDropped:'这次没有带上截图：截图不是当前页面，或者这版 Cindy 还不能接收图片。',withShot:'附带页面截图',addToChat:'添加到对话',pageQuote:'网页上选中的文字，取消选中后自动去掉。',quotesMax:'一个问题最多带 8 段引用。',quotesCut:'引用的文字较多，发送时缩短了一部分。',shortcutHint:'随时按 {{keys}} 打开或关闭 Cindy。',addImage:'添加图片',addImageHint:'从电脑里选一张图片，和问题一起发送',imageLabel:'图片',removeImage:'去掉图片',withImage:'附带图片',imageFailed:'这张图片没能添加，请换一张 PNG、JPEG、WebP 或 GIF 图片。',imagesMax:'每次提问最多带 3 张图片，多出的没有添加。',imagesLimit:'每次最多带 3 张图片',imagesOne:'这次只带上了第一张图片：更新 Cindy 后可以一次发送多张。',imageDropped:'这次没有带上图片：请在 Cindy 中更新 Cindy Chrome 插件后再发送图片。',dropImage:'松开即可添加图片',queueFull:'最多排队 5 个问题，等一条回答完成后再发送这一条。',pageSlow:'网页没有及时响应，这次提问没有带上网页文字。',noText:'当前网页没有可读取的文字，Cindy 会自己查看页面。',upgrade:'请在 Cindy 中更新 Cindy Chrome 插件后使用网页聊天。',stopped:'已停止',stopping:'正在停止…',permissionLimited:'这次回答按「自动审批」运行：Cindy 里这个插件的 AI 设置不允许完全访问。',ranReviewed:'按自动审批运行',ranAsking:'按逐项确认运行',permissionAsking:'这次回答按 Cindy 的默认权限运行，有后果的操作逐项问你：Cindy 里这个插件的 AI 设置不允许所选的权限，或你在 Cindy 中没有允许。',permissionUnasked:'这次没能向你申请所选的权限（可能已有一个授权窗口开着，或 Cindy 正忙），先按默认权限运行，有后果的操作逐项问你；下次提问会再试。',permissionRetryInCindy:'之前申请所选权限没有完成，这次先按 Cindy 的默认权限运行，有后果的操作逐项问你。在 Cindy 中打开这个对话，可以在那里重新申请。',stageReconnecting:'正在接回这次回答…',stopUnconfirmed:'已停止等待，但 Cindy 没有确认停止：正在进行的那一步可能已经生效，请以页面为准。',unfinished:'未完成',resume:'继续完成剩下的',resumeAsk:'继续完成我上一个请求里还没做完的部分。',widenTitle:'要接着做，Cindy 需要在 {{site}} 上操作。',widenHint:'只对这个对话有效，可以随时收回。',widenAllow:'允许并继续',widenDecline:'不用了',widenAsk:'我允许这个对话在 {{site}} 上操作了，请接着完成刚才的任务。',widenAllowed:'已允许在 {{site}} 上操作',widenDeclined:'没有允许在 {{site}} 上操作，已完成的部分保留',scopeSite:'也可在 {{site}} 操作',inCindy:'在 Cindy 中',inCindyOpen:'在 Cindy 中查看',scopeStopped:'已收回这个网站，当前回答也随之停止。',scopeRemove:'不再允许这个对话在 {{site}} 上操作',queuePaused:{stopped:'已停止：下面排队的问题等你决定再发。',failed:'上一条没有完成：下面排队的问题等你决定再发。',restored:'Cindy Chrome 重新启动过：下面排队的问题都保留着，等你决定再发。',pageChanged:'页面已经变了：下面排队的问题是针对之前的页面提的。'},queueResume:'继续发送',queueResumeHere:'按当前页面发送',queueFor:'针对：{{title}}',queueImagesLost:'图片未能保留',send:'发送',stop:'停止',thinking:'正在阅读网页…',copy:'复制',copied:'已复制',bubbleColor:'我的消息气泡颜色',bubbleFollow:'跟随 Cindy',bubbleCustom:'自定义颜色',bubbleNames:{default:'默认',peach:'蜜桃',yellow:'暖黄',sage:'鼠尾草绿',blue:'天蓝',lavender:'薰衣草紫',red:'浅红'},fontSize:'字体大小',fontSizeSmaller:'减小字号',fontSizeLarger:'增大字号',fontSizeReset:'恢复默认',truncated:'回答太长，这里没有显示完。去 Cindy 里看完整内容。',waitingInCindy:'Cindy 里在等你确认，确认后才能继续。',regenerate:'重新生成',removeQuote:'去掉引用',historyEmpty:'还没有历史对话。',deleteChat:'删除对话',deletedChat:'已删除「{{title}}」',undo:'撤销',answering:'回答中…',noTask:'先问一个问题，再到 Cindy 中继续。',openFailed:'没能在 Cindy 中打开这个对话，请确认 Cindy 正在运行。',justNow:'刚刚',chatFailed:'Cindy 回答这个问题时出错了，请重试或换一个模型。',
    queueSend:'这条回答完成后发送',steerSend:'插话：补充给正在写的回答',askMore:'继续聊一聊…',attach:'添加',addTabs:'添加标签页',addTabsHint:'把其他打开的网页一起带进这次提问',prompts:'快捷指令',actReview:'Auto',actReviewHint:'操作由 AI 模型审批，可能需要额外等待；必要时由你确认。',actFull:'Full',actFullHint:'常规操作直接允许，可访问工作区外文件和联网执行命令。',actLabel:'权限：{{mode}}',modeNextTurn:'正在进行的回答保持原来的权限，新的权限从下一次提问起生效。',promptsHint:'在输入框里输入 / 也能打开',noTabs:'这个窗口里没有其他可添加的网页。',tabsLimit:'最多添加 3 个',removeTab:'移除标签页',queued:'排队中',removeQueued:'取消排队',edit:'修改后重发',toBottom:'跳到底部',working:'正在工作…',worked:'已工作 {{duration}}',stepCount:'{{n}} 步',stepOne:'1 步',waitingUser:'Cindy 需要你确认一个操作才能继续。',waitingStep:'Cindy 需要你确认这一步：{{step}}',askTitle:{command:'Cindy 想运行命令','file-read':'Cindy 想读取文件','file-write':'Cindy 想修改文件',browser:'Cindy 想在浏览器里执行一步',plugin:'Cindy 想使用 {{tool}}',tool:'Cindy 想使用 {{tool}}'},questionTitle:'Cindy 有问题想问你',planTitle:'Cindy 想按这份计划开始',deny:'拒绝',allow:'允许',allowInCindy:'去 Cindy 允许',approveTitle:'这一步需要你确认',approveHint:'允许后，Cindy 只会执行这一步一次，两分钟内有效。',approveAllow:'允许这一步',approveDeny:'不用了',approvedAsk:'我允许这一步：{{step}}。执行一次，然后继续。',approveKinds:{submit:'提交',action:'点击',edit:'修改',choose:'选择'},unnamed:{'this control':'页面上的一个控件','a spot between controls':'控件之间的空白处','a control':'页面上的一个控件','this link':'这个链接','a form':'这个表单','an editable area':'一个可编辑区域','a field that already has text':'一个已有内容的输入框','an element it could not identify':'一个无法识别的元素','a choice':'一个选项','a keyboard shortcut':'一个快捷键','a password or security code field':'密码或验证码输入框','file upload':'上传文件','drag and drop':'拖放','a link to another site':'通往其他网站的链接','Enter':'回车键'},approveAfter:'现在允许，这条回答结束后就执行这一步。',approveQueued:'已允许，这条回答结束后就执行这一步。',approveAllowed:'已允许',askedOn:'在「{{page}}」上',readTranscript:'已读视频字幕',allowOnce:'允许一次',handleInCindy:'去 Cindy 处理',submitAnswer:'提交回答',answerPlaceholder:'或者直接写你的回答',answeringNow:'正在提交…',answeredNote:'已提交，Cindy 会接着做。',allowHint:'请在弹出的 Cindy 窗口里再确认一次。',allowCancelled:'你在 Cindy 的确认框里取消了，这一步还在等你。',allowElsewhere:'这一步需要在 Cindy 里处理。',allowBusy:'Cindy 里已经开着一个确认框，或者你刚取消过这一步，稍等一下再试。',planCut:'计划比这里显示的更长。',searchChats:'搜索对话',noChatMatch:'没有匹配的对话。',reviewInCindy:'去 Cindy 确认',
    verbs:{search:'搜索',fetch:'访问',run:'运行',read:'读取',find:'查找',edit:'编辑',browse:'浏览器',agent:'委派',tool:'调用',page:'读取页面',click:'点击',type:'输入',key:'按键',choose:'选择',hover:'悬停',drag:'拖动',scroll:'滚动',open:'打开',tabs:'查看标签页',shot:'截图',wait:'等待',close:'关闭',upload:'上传'},thought:'思考 {{duration}}',thoughtBrief:'思考',moreSteps:'另有 {{n}} 步',workOverview:'共 {{n}} 步',workFailed:'出错 {{n}}',stepStates:{running:'进行中',done:'已完成',failed:'失败',skipped:'未执行',waiting:'已请你确认',unknown:'结果未确认'},stepErrors:{CONFIRMATION_REQUIRED:'这一步需要你在页面上自己完成',STEP_HALTED:'已经按下，但点击前它变成了有后果的操作，所以没有点下去；页面可能已对按下有反应',REVIEW_REQUIRED:'先交给 Cindy 审批',PAGE_LEASE_FORBIDDEN:'侧边栏对话里不能用这种操作',PAGE_LEASE_ENDED:'这个页面已不再交给 Cindy 操作',PAGE_LEASE_TAB_GONE:'标签页已关闭',TAB_CLOSED:'标签页已关闭',PAGE_OUT_OF_SCOPE:'超出了当前网站',CONTENT_NOT_READY:'等了一会儿，页面内容还没出现',PAGE_LOAD_TIMEOUT:'页面没能及时加载完',STALE_REF:'页面已变化，需要重新读取',PAGE_CHANGED:'页面已变化，需要重新读取',ELEMENT_NOT_FOUND:'页面上找不到它',ELEMENT_NOT_VISIBLE:'它不在页面可见区域',ELEMENT_DISABLED:'这个控件当前不可用',SESSION_CHANGED:'浏览器连接已切换',TAB_ACCESS_FAILED:'Cindy 访问不了这个页面',PAGE_ACCESS:'Cindy 访问不了这个页面',PAGE_LEASE_TAB_UNREADABLE:'Cindy 读不了这个页面',SCREENSHOT_TIMEOUT:'Chrome 没能及时截图',TAB_NOT_VISIBLE:'标签页当前不在前面，截不了图',WAIT_TIMEOUT:'等到时限也没有出现',STOPPED:'你已在页面上停止 Cindy',INVALID_ELEMENT:'这个元素不能这样操作',OPTION_NOT_FOUND:'列表里没有这个选项',PAGE_OPERATION_FAILED:'这一步被中途打断，正在重新查看页面',SNAPSHOT_SUPERSEDED:'页面已变化，需要重新读取',USER_WINDOW:'这样会改变你正在用的窗口，没有执行',EXTENSION_TIMEOUT:'Chrome 扩展没有及时响应',REDIRECT_BLOCKED:'页面跳到了不允许的网站'},stepFailed:'这一步没有成功',today:'今天',yesterday:'昨天',earlier:'更早',withTabs:'另附 {{n}} 个标签页',
    updateManual:'扩展 v{{version}} 未能自动更新。任务结束后，请在浏览器扩展管理页重新加载 Cindy。',updateReady:'扩展 v{{version}} 已就绪。收起侧栏后会在空闲时更新。其他标签页的侧栏没有待发内容时也能自动更新。',imageNotSent:'没能添加图片，问题尚未发送。请重新添加图片，或再次发送以略过这张图。',draftLabel:'草稿',reconnecting:'正在重新连接 Cindy，问题尚未发送。',myPrompts:'我的指令',builtinPrompts:'内置',noPromptMatch:'没有匹配的指令，继续输入会按原文提问。',promptsSetting:'快捷指令',promptsSettingHint:'在输入框里输入 / 使用',promptName:'名称',promptText:'让 Cindy 做什么',addPrompt:'添加',deletePrompt:'删除指令',
    builtins:[['总结','用几段话总结这个网页。'],['要点','用列表列出这个网页的关键要点。'],['通俗解释','用简单的话解释这个网页里难懂的部分。'],['翻译','把这个网页的主要内容翻译成中文，保留原有结构。'],['行动项','列出这个网页里的待办事项和决定，写明负责人和时间（如果有）。'],['提取数据','把这个网页里的主要数据整理成表格。']]};
  Object.assign(en,{
    confirmMode:'Confirm the permission change in Cindy.',
    recap:'Answer from existing results',recapAsk:'Answer my previous question using only the results already obtained. Do not use tools or repeat any actions. Mention any gaps.',
    allBrief:'Extract highlights from all pages',allBriefLabel:'Page highlights',useText:'Use regular text for all pages',
    preview:'Preview page text',previewHint:'Pages are read again when sending. Images may reduce the available space.',
    previewRefresh:'Read again',previewClose:'Close preview',previewLoading:'Reading pages…',previewLength:'{{n}} characters',previewCut:'Shortened',
    previewMissing:'Couldn’t read {{n}} added page(s).',previewEmpty:'No readable text. Only the page details will be included.',previewError:'Couldn’t read these pages. Check the tabs and try again.',
    pageBrief:'Extract page highlights',briefLabel:'Page highlights',briefHint:'Use changed files, sample rows, headings or errors for this question',removeBrief:'Use regular page text instead',
    briefKinds:{files:'Changed files',review:'Review overview',tables:'Metrics & sample rows',outline:'Document outline',errors:'Error excerpts',plain:'Page text',pdf:'PDF',video:'Video transcript'},
    tabsDone:'Done',tabsCount:'{{n}} / 3 selected',tabsFull:'3 / 3 selected',searchTabs:'Search by title or site',noMatchingTabs:'No matching tabs',
    nextQuestion:'Next',backQuestion:'Previous',multiSelect:'Select all that apply',
    questionsCount:'{{n}} questions',questionNav:'Questions in this chat',closeNav:'Close questions',findTurn:'Search questions and answers',noTurn:'No matching questions or answers',jumpQuestion:'Answer a question',jumpApproval:'Review a request',jumpReply:'New reply',
    manageQuestions:'Manage questions',invalidToolInput:'The tool rejected these parameters.',toolDenied:'This operation was not authorized.',toolTimeout:'The tool timed out.',toolBusy:'The task is busy.',toolCancelled:'This request was cancelled.',modelUnavailable:'The model is unavailable.',
    missingRoute:'The selected model is unavailable. Retry or choose another model.',checkModels:'Retry',
    imagePreparing:'Preparing image',waitingImages:'Preparing images… Press Esc to cancel sending.',
    preparingModel:'Loading your model… Esc cancels sending.',modelNotReady:'The selected model is unavailable. Your draft is saved. Check the model before sending.',
    preparingChat:'Connecting to Cindy… Press Esc to cancel sending.',checkBeforeSend:'Chat settings or context changed. Review your draft before sending.',
    retryAuto:'Use Auto for this chat',reviewRetry:'Review and resend',notSent:'Not sent',noDispatch:'Cindy could not start this request. Review it before resending.',
    filesDelivered:'Deliverables',filesMade:'Files created in this message',filesMore:'Show {{n}} more',filePreview:'Preview: {{name}}',fileDownload:'Download',fileReading:'Reading… {{percent}}%',fileTab:'Open in a tab',fileFailed:'This file could not be read. You can open it in Cindy.',fileOpen:'Open this task in Cindy: {{name}}',
    rhythm:'Work rhythm',openFailedStep:'Show first failure',openPhase:'Show steps',asyncQuestion:'Question in Cindy',openQuestion:'View question in Cindy',answerSync:'Your answer will appear here.',workDetails:'Work details',localPage:'This local or private page isn’t attached. You can still ask a question.',restrictedPage:'Chrome restricts access to this page. You can still chat without it.',resendEdit:'Resend',
    editChanged:'The conversation changed. Check the latest question before editing again.',editQueuedFirst:'Finish or remove queued questions before editing.',editMissing:'Some original attachments are unavailable and will be left out.',editHint:'Resending replaces this reply. Actions already taken will remain.',
    expandQuestion:'Show full text',collapseQuestion:'Collapse',previousQuestion:'Jump to previous question',noResults:'No results',
    reading:'Reading pages',checkingTabs:'Checking tabs',closingTabs:'Closing temporary tabs',
    searching:'Searching the web',openingPage:'Opening page',readingFiles:'Reading content',editing:'Editing',runningCmd:'Running command',
    openedPages:'{{n}} pages opened',openedOne:'1 page opened',awaitingReply:'Thinking…',writing:'Writing the reply',
    confirm:'Waiting for you',keptTab:'This tab was kept because it could not be closed safely.',
    groupHint:'Pages Cindy opens are in a tab group. Allow tab group access to label it with a green “Cindy”.',groupHintAllow:'Allow',groupHintLater:'No thanks',
    savingChat:'Updating chat settings…',queuedChange:'After this answer: ',cancelChange:'Cancel change',changeInterrupted:'The pending change was interrupted. Select it again.',
    questionTooLong:'Shorten this question to 4,000 characters before sending.',
    queueTextLimit:'Over 4,000 characters. Shorten the draft first. The question is still queued.',
    queueImageLimit:'Over 3 images. Remove an image from the draft first. The question is still queued.',
    queueTabLimit:'Over 3 tabs. Remove a tab from the draft first. The question is still queued.',
    queueQuoteLimit:'Over 8 quotes. Remove a quote from the draft first. The question is still queued.',
    queueShotMoved:'The screenshot belongs to a different page. The question is still queued.',
    editQueued:'Edit in input box',previewImage:'Preview image',closePreview:'Close preview',
    historyAll:'All chats',historyRecent:'Recent',historyProject:'This project',historyThisSite:'This site',historyLoading:'Loading tasks from Cindy…',historyMore:'Load more',historyRetry:'Try again',historyProjectEmpty:'No tasks in {{project}} yet.',
    appKeeps:'Uses this task’s own model and permissions',appPermission:'This task’s own permission setting',appLoading:'Loading this task from Cindy…',appEmpty:'This task has no messages to show yet.',appSent:'Sent to Cindy. Waiting for a reply…',appSteered:'Steered into the running task',appSteerTag:'Steered',appQueuedTag:'Queued',appQueuedAt:'Queued #{{n}}',appQueuedNote:'Queued in Cindy. Will run after the current turn.',appSteerFallback:'Could not steer right now; queued for after this turn.',appQueueConsuming:'Sending queued message…',historyNoSiteMatch:'No chats on {{site}} yet.',
    sectionAppearance:'Appearance',sectionReading:'Translation & Subtitles',sectionTabs:'Tabs & Windows',sectionPrompts:'Quick Prompts',
    editPrompt:'Edit prompt',savePrompt:'Save',cancelEdit:'Cancel',
    connectGuideTitle:'Cindy is not connected',connectGuideBody:'Make sure Cindy is running with the Cindy Chrome plugin enabled.',
    upgradeGuideTitle:'Update Cindy Chrome',upgradeGuideBody:'Update the Cindy Chrome plugin in Cindy to unlock webpage chat.',
    openCindy:'Open Cindy',recheckConnection:'Check again',checkingConnection:'Checking…',
  });
  Object.assign(zh,{
    confirmMode:'请在 Cindy 中确认权限变更。',
    recap:'用已有结果回答',recapAsk:'只根据上一轮已取得的结果回答原问题，不调用工具，不重复任何操作。资料不足的地方请说明。',
    allBrief:'提取各页要点',allBriefLabel:'网页要点',useText:'各页改用普通正文',
    preview:'预览网页内容',previewHint:'发送时会重新读取网页。附加图片可能减少可用字数。',
    previewRefresh:'重新读取',previewClose:'关闭预览',previewLoading:'正在读取网页…',previewLength:'{{n}} 字',previewCut:'已截断',
    previewMissing:'有 {{n}} 个附加页无法读取。',previewEmpty:'未读到正文，只会附上页面信息。',previewError:'未能读取网页，请检查标签页后重试。',
    pageBrief:'提取本页要点',briefLabel:'本页要点',briefHint:'本次优先带上改动文件、表格样例、文档提纲或报错',removeBrief:'改用普通网页正文',
    briefKinds:{files:'改动文件',review:'评审概览',tables:'指标与表格样例',outline:'文档提纲',errors:'报错摘要',plain:'网页正文',pdf:'PDF',video:'视频字幕'},
    tabsDone:'完成',tabsCount:'已选 {{n}} / 3',tabsFull:'已选 3 / 3，已达上限',searchTabs:'搜索标题或网站',noMatchingTabs:'没有匹配的标签页',
    nextQuestion:'下一题',backQuestion:'上一题',multiSelect:'可多选',
    questionsCount:'{{n}} 条提问',questionNav:'提问导航',closeNav:'关闭提问导航',findTurn:'搜索提问和回答',noTurn:'没有匹配的提问或回答',jumpQuestion:'有问题等你回答',jumpApproval:'有操作等你确认',jumpReply:'有新回复',
    manageQuestions:'管理提问卡片',invalidToolInput:'工具没有接受这次调用的参数。',toolDenied:'这项操作未获授权。',toolTimeout:'工具响应超时。',toolBusy:'任务正忙。',toolCancelled:'这次请求已取消。',modelUnavailable:'模型暂时不可用。',
    missingRoute:'所选模型暂不可用，重试或选择其他模型。',checkModels:'重试',
    imagePreparing:'正在处理图片',waitingImages:'正在准备图片，按 Esc 可取消发送。',
    preparingModel:'正在加载所选模型，按 Esc 可取消发送。',modelNotReady:'所选模型不可用，已保留草稿，请检查模型后再发送。',
    preparingChat:'正在准备对话，按 Esc 可取消发送。',checkBeforeSend:'对话设置或上下文已变化，请检查后再发送。',
    retryAuto:'此对话改用 Auto',reviewRetry:'检查后重发',notSent:'未发送',noDispatch:'这条提问未执行，可以检查原文后重发。',
    filesDelivered:'本次成果',filesMade:'本条消息生成的文件',filesMore:'再显示 {{n}} 个',filePreview:'预览：{{name}}',fileDownload:'下载',fileReading:'正在读取… {{percent}}%',fileTab:'在标签页中打开',fileFailed:'没能读取这个文件，可以在 Cindy 中打开。',fileOpen:'在 Cindy 中打开这个任务：{{name}}',
    rhythm:'工作节奏',openFailedStep:'查看第一处出错',openPhase:'点击跳到这一段',asyncQuestion:'在 Cindy 中提问',openQuestion:'在 Cindy 中查看问题',answerSync:'回答后会同步到这里。',workDetails:'工作过程',localPage:'本机或内网页面不会附带到对话中。你仍可直接提问。',restrictedPage:'Chrome 限制了此页的访问。你仍可直接提问。',resendEdit:'重发',
    editChanged:'对话已变化，请核对最后一条提问后再修改。',editQueuedFirst:'请先发完或移除排队中的问题，再修改上一条。',editMissing:'部分原附件已失效，重发时不会附带。',editHint:'重发会替换这条回复，已执行的操作不会撤销。',
    expandQuestion:'展开全文',collapseQuestion:'收起',previousQuestion:'跳到上一条提问',noResults:'无结果',
    reading:'正在查阅网页',checkingTabs:'正在核对标签页',closingTabs:'正在关闭临时页',
    searching:'正在搜索',openingPage:'正在打开网页',readingFiles:'正在读取内容',editing:'正在编辑',runningCmd:'正在运行命令',
    openedPages:'已打开 {{n}} 页',openedOne:'已打开 1 页',awaitingReply:'正在思考…',writing:'正在回复',
    confirm:'等你确认',keptTab:'无法确认能否安全关闭，已保留此页。',
    groupHint:'Cindy 打开的网页已放进标签组。允许访问标签组后，这个组会显示为绿色的「Cindy」。',groupHintAllow:'允许',groupHintLater:'不用了',
    savingChat:'正在更新对话设置…',queuedChange:'本轮结束后切换到',cancelChange:'取消切换',changeInterrupted:'上次切换已中断，请重新选择。',
    questionTooLong:'请将问题精简到 4000 个字符以内再发送。',
    queueTextLimit:'合并后超过 4000 个字符，请先精简草稿。问题仍在队列中。',
    queueImageLimit:'合并后超过 3 张图片，请先移除草稿中的图片。问题仍在队列中。',
    queueTabLimit:'合并后超过 3 个标签页，请先移除草稿中的标签页。问题仍在队列中。',
    queueQuoteLimit:'合并后超过 8 段引用，请先移除草稿中的引用。问题仍在队列中。',
    queueShotMoved:'截图来自其他页面，问题仍在队列中。',
    editQueued:'放回输入框修改',previewImage:'查看大图',closePreview:'关闭预览',
    historyAll:'全部对话',historyRecent:'最近',historyProject:'当前项目',historyThisSite:'当前网站',historyLoading:'正在读取 Cindy 里的任务…',historyMore:'加载更多',historyRetry:'重试',historyProjectEmpty:'「{{project}}」还没有任务。',
    appKeeps:'沿用原任务的模型和权限',appPermission:'沿用这个任务自己的权限设置',appLoading:'正在从 Cindy 读取这个任务…',appEmpty:'这个任务还没有可显示的内容。',appSent:'已送达 Cindy，等待回复…',appSteered:'已插话到当前任务',appSteerTag:'已插话',appQueuedTag:'排队中',appQueuedAt:'排队第 {{n}} 条',appQueuedNote:'已在 Cindy 排队，当前轮结束后发送',appSteerFallback:'当前暂无法插话，已转入排队等待本轮结束',appQueueConsuming:'正在发送排队消息…',historyNoSiteMatch:'{{site}} 还没有历史对话。',
    sectionAppearance:'外观',sectionReading:'网页翻译与字幕',sectionTabs:'标签页与窗口',sectionPrompts:'快捷指令',
    editPrompt:'编辑指令',savePrompt:'保存',cancelEdit:'取消',
    connectGuideTitle:'尚未连接到 Cindy',connectGuideBody:'请确认 Cindy 客户端正在运行，并已开启 Cindy Chrome 插件。',
    upgradeGuideTitle:'需要更新 Cindy Chrome',upgradeGuideBody:'请在 Cindy 中更新 Cindy Chrome 插件以使用网页对话功能。',
    openCindy:'打开 Cindy',recheckConnection:'重新检查',checkingConnection:'正在检查…',
  });
  let locale='en',copy=en,tab=null,windowId,lookup=0,ready=false,configured=false,connectError=null,features=[],followUp='queue',chat=null;
  let recall=-1,recalling=false,delayedSend=null,focusOnOpen=true;
  const {ownTab,tabInfo}=globalThis.CindyPanelStart;
  const readingPosition=globalThis.CindyReadingPosition.create($('messages'),chrome.storage.session,globalThis.CindyPanelStart.position);
  const pageable=t=>!!t&&/^https?:/.test(t.url||'');
  const pageIssue=t=>pageable(t)?globalThis.MyBrowserNetwork.chatPageIssue(t.url):null;
  const attachable=t=>pageable(t)&&!pageIssue(t);
  const pageHint=()=>pageIssue(tab)==='local'?copy.localPage:pageIssue(tab)?copy.restrictedPage:'';
  const attached=()=>!!chat&&attachable(tab)&&!chat.detached;
  // Cindy and the plugin both have to carry pictures for a screenshot to reach the model.
  const canScreenshot=()=>attached()&&features.includes('learning-image-v1')&&features.includes('webpage-chat-image-v1');
  // A picture the user adds belongs to no page, so it can go with any chat.
  const canAddImage=()=>!!chat&&ready&&features.includes('learning-image-v1')&&features.includes('webpage-chat-upload-v1');
  function pageKind(url){
    let u;try{u=new URL(url);}catch{return 'article';}
    const host=u.hostname.replace(/^www\./,''),path=u.pathname;
    if(/\.pdf$/i.test(path))return 'pdf';
    if(/(^|\.)youtube\.com$/.test(host)&&(path==='/watch'||path.startsWith('/shorts/'))||host==='youtu.be'||/(^|\.)bilibili\.com$/.test(host)&&path.startsWith('/video/')||host==='vimeo.com'&&/^\/\d+/.test(path)||/(^|\.)tiktok\.com$/.test(host)&&path.includes('/video/'))return 'video';
    if(/^(github\.com|gitlab\.com|stackoverflow\.com|npmjs\.com|pypi\.org|developer\.mozilla\.org|crates\.io|pkg\.go\.dev)$/.test(host)||/^(docs|developer|developers|api)\./.test(host)||/(^|\.)readthedocs\.io$/.test(host)||/\/(docs?|api|reference|guide)(\/|$)/.test(path))return 'code';
    return 'article';
  }

  // ---- Connection to the background ----
  let port=null,needsWatch=true,configWaiters=[],pendingUpdate=null;
  function connect(start){
    needsWatch=true;
    const onDisconnect=()=>{
      pagePreview.close();
      port=null;ready=false;configured=false;pendingUpdate=null;
      modelsPromise=null;modelData={...modelData,state:'idle'};
      cancelDelayedSend();editor?.unlock();paintUpdate();scheduleSync();dropUndo();controls();
      for(const waiter of configWaiters)waiter.reject(Error('CINDY_DISCONNECTED'));
      configWaiters=[];
      for(const done of mediaWaiters.values())done(null);
      for(const done of shotFullWaiters.values())done(null);
      for(const item of imageWaiters.values())item.done(false);
      setTimeout(()=>{
        connect();flushDraft();refresh(true).catch(()=>{});
        if(!$('history-view').hidden){send({type:'history',open:true});loadAppTasks();}
        checkConnection();
      },200);
    };
    port=start?.take(onPortMessage,onDisconnect);
    if(port)return true;
    port=chrome.runtime.connect({name:'cindy-chat'});
    port.onMessage.addListener(onPortMessage);
    port.onDisconnect.addListener(onDisconnect);
    return false;
  }
  const send=m=>{
    if(!port)return false;
    try{port.postMessage(m);return true;}catch{return false;}
  };
  const pagePreview=globalThis.CindyPagePreview.create({el,iconButton,send});
  // A chat opened in Cindy may go on there: while the panel is in view, what is asked there is read back.
  const syncSchedule=globalThis.CindyChatSync.create({send:chatId=>send({type:'sync',chatId})});
  function scheduleSync(immediate=false,changed=false){
    const id=port&&chat?.inCindy&&!chat.pending&&!document.hidden&&(!$('messages').hidden||chat.appLoading)?chat.id:null;
    const last=chat?.messages.at(-1);
    syncSchedule.watch(id,{immediate,changed,working:!!last?.running||!!last?.appSent&&Date.now()-last.at<600000,waiting:!!last?.waiting||askedInApp(last)});
  }
  const watch=()=>{needsWatch=!send({type:'watch',tab:tabInfo(tab),compactCheck:true});};
  function configure(requested=false){
    return new Promise((resolve,reject)=>{
      if(!requested&&!configWaiters.length&&!send({type:'config'})){reject(Error('CINDY_DISCONNECTED'));return;}
      configWaiters.push({resolve,reject});
      askConfigAgain();
    });
  }
  // The browser may put the extension's background to sleep with the question still open; asking again
  // wakes it. Whichever answer comes first counts.
  let configTimer=null;
  function askConfigAgain(tries=0){
    clearTimeout(configTimer);
    configTimer=setTimeout(()=>{if(configWaiters.length&&tries<5&&send({type:'config'}))askConfigAgain(tries+1);},4000);
  }
  async function checkConnection(requested=false){
    try{
      await configure(requested);
      if(features.includes('webpage-chat-models-v1'))loadInitialModel();
      else paintModelWarning();
      resumePreparedSend();
    }catch(error){
      cancelDelayedSend();
      configured=false;ready=false;
      connectError=error?.message||'CINDY_DISCONNECTED';
      render();controls();paintHistory();
    }
  }
  function retryConnection(button){
    button.disabled=true;button.textContent=copy.checkingConnection;
    checkConnection().finally(()=>{
      if(button.isConnected){button.disabled=false;button.textContent=copy.recheckConnection;}
    });
  }
  function reportUpdateIdle(){
    if(!pendingUpdate||pendingUpdate.manual)return;
    const idle=document.hidden&&ownTab!=null&&tab?.id===ownTab&&chat&&!chat.pending&&!pendingDraft&&!$('question').value&&
      !editor&&!imageJobs.size&&!callWaiters.size&&!undoable&&!document.querySelector('dialog[open]')&&
      ![...document.querySelectorAll('.prompt-form input,.prompt-form textarea')].some(field=>field.value);
    send({type:'updateIdle',version:pendingUpdate.version,tabId:idle?ownTab:null});
  }
  function onPortMessage(m){
    if(m?.type==='pagePreview'){pagePreview.receive(m);return;}
    if(m?.type==='revisionRetry'){
      const edit=m.edit,button=$('messages').querySelector('.turn.user .turn-action');
      if(button&&chat?.id===edit.chatId&&chat.messages.findLast(item=>item.role==='user')?.at===edit.at&&chat.url===edit.url)
        editQuestion(button.closest('.turn'),button,edit);
      return;
    }
    if(m?.type==='revisionRejected'&&m.chatId===chat?.id){
      editor?.unlock();setStatus(copy[m.key]||copy.editChanged,true);return;
    }
    if(m?.type==='extensionUpdate'){
      pendingUpdate=m.version?m:null;
      paintUpdate();reportUpdateIdle();
      return;
    }
    if(m?.type==='config'){
      const waiters=configWaiters;configWaiters=[];
      if(m.ok){
        configured=true;connectError=null;
        if(typeof m.userBubble==='string'){appBubble=m.userBubble;paintBubble();}
        locale=m.locale||'en';features=m.features||[];followUp=m.followUp==='steer'?'steer':'queue';ready=features.includes('webpage-chat-v1');
        labels();
        if(!$('history-view').hidden){if(appTasks.state==='idle')loadAppTasks();paintHistory();}
        if(project&&features.includes('webpage-chat-projects-v1'))loadProjects().catch(()=>{});
        if(!ready)setStatus(copy.upgrade);
        else if($('status').textContent===copy.upgrade)setStatus('');
        if(chat){render();controls();}
        for(const w of waiters)w.resolve(m);
      }else for(const w of waiters)w.reject(Error(m.error||'CINDY_DISCONNECTED'));
      return;
    }
    if(m?.type==='media'){mediaWaiters.get(m.id)?.(m);return;}
    if(m?.type==='shotFull'){shotFullWaiters.get(m.id)?.(m);return;}
    if(m?.type==='imageResult'){
      const item=imageWaiters.get(m.uploadId);
      if(item&&item.chatId===m.chatId)item.done(m.ok===true);
      return;
    }
    if(m?.type==='call'){callWaiters.get(m.id)?.(m);return;}
    if(m?.type==='bubble'){appBubble=m.userBubble||'default';paintBubble();return;}
    if(m?.type==='chatStatus'){
      if(m.chatId!==chat?.id||chat.pending)return;
      chat.chatTitle=m.chatTitle||'';
      chat.usage=globalThis.CindyLearning.chatUsage(m.usage);
      chat.quota=globalThis.CindyLearning.chatQuota(m.quota);
      if(m.taskModel)applyTaskModel(m.taskModel);
      paintSession();return;
    }
    if(m?.type==='taskModel'){
      if(chat&&chat.id===m.chatId)applyTaskModel(m.taskModel);
      return;
    }
    if(m?.type==='settingsChecked'){
      if(chat?.checkingSettings&&m.chat?.id===chat.id)applyChat({...m.chat,messages:chat.messages});
      return;
    }
    if(m?.type==='chat'){if(m.reset||(!m.chat&&tab)){watch();return;}applyChat(m.chat);return;}
    if(m?.type==='readActivity'){
      const p=chat?.pending;
      if(p&&chat.id===m.chatId&&p.id===m.runId&&Number.isSafeInteger(m.opened)&&m.opened>(p.opened||0)){
        p.opened=m.opened;
        const view=progressViews.get(streamNode);
        if(view)paintActivity(view,p);
      }
      return;
    }
    if(m?.type==='stream'){if(chat?.pending&&chat.id===m.chatId&&(!m.runId||m.runId===chat.pending.id)){Object.assign(chat.pending,{started:m.started||chat.pending.started,text:m.text,stage:m.stage,stopping:m.stopping===true,steps:Array.isArray(m.steps)?m.steps:[],timeline:Array.isArray(m.timeline)?m.timeline:[],waiting:m.waiting===true,interaction:m.interaction||null,answering:m.answering||null,answered:m.answered||null});paintStream();}return;}
    if(m?.type==='history'){paintHistory(m.items||[]);return;}
    if(m?.type==='appTasks'){receiveAppTasks(m);return;}
    if(m?.type==='linkTitle'){titleWaiters.get(m.id)?.(m.title||'');return;}
    if(m?.type==='linkOpened'){if(!m.ok)setStatus(copy.openFailed,true);return;}
    if(m?.type==='continued'){if(m.chatId!==chat?.id)return;$('continue').disabled=false;
      const questionLink=$('messages').querySelector('.question-link button');
      if(questionLink)questionLink.disabled=false;
      if(m.ok){setStatus('');chat.inCindy=true;scheduleSync(true);}else setStatus(m.error==='NO_TASK'?copy.noTask:copy.openFailed,true);}
  }
  let appliedRestore=null,wasPending=false,allowing=null,openShortcut='',localNote=null,focusedAsk=null;
  function applyChat(next){
    if(next)withQuoteEdits(next);
    const previous=chat,switched=next?.id!==previous?.id;
    if(switched||previous?.brief!==next?.brief||previous?.url!==next?.url||!sameSnapshot(previous?.tabs,next?.tabs))pagePreview.close();
    if(switched)readingPosition.save(previous?.id);
    chat=next;
    const recoveryChanged=chat?.messages.at(-1)?.failed==='TASK_PERMISSION_EXCEEDED'&&
      (chat?.settings?.full!==previous?.settings?.full||chat?.changing!==previous?.changing);
    if(editor&&(switched||next?.pending||!sameSnapshot(next?.messages,previous?.messages)||next?.url!==previous?.url))editor.close(false);
    agentMode=chat?.settings?.full?'full':'auto';
    project=chat?.settings?.project||null;
    if(project&&projectList.state==='idle'&&features.includes('webpage-chat-projects-v1'))loadProjects().catch(()=>{});
    paintAct();paintProject();paintChange();paintAppTask();
    const messagesChanged=switched||!sameSnapshot(next?.messages,previous?.messages);
    scheduleSync(!switched&&wasPending&&!chat?.pending,messagesChanged);
    if(switched){answerFiles.close();for(const done of mediaWaiters.values())done(null);}
    globalThis.CindyMarkdown.configure({mediaScope:chat?.id,mediaPaused:!!chat?.pending});
    const ended=!switched&&wasPending&&!chat?.pending;wasPending=!!chat?.pending;
    if(switched)unreadReply=false;
    else if(!stuck&&chat?.messages.at(-1)?.role==='assistant'&&!chat.messages.at(-1).running&&
      (ended||previous?.messages?.at(-1)?.running||chat.messages.length>previous.messages.length))unreadReply=true;
    const box=$('question');
    if(switched){
      cancelDelayedSend();flushDraft();menu.close();picker.close();
      box.clear();box.value=chat?.draft||'';contextState=null;placing=true;appliedRestore=chat?.restore??null;recall=-1;grow();
    }
    // Questions given back (a failure, Stop with questions waiting, or Edit) join what is being typed
    // instead of replacing it: they come first, since they were asked first.
    else if(chat?.restore&&chat.restore!==appliedRestore){
      appliedRestore=chat.restore;
      const typed=box.value.trim(),back=(chat.draft||'').trim(),apart=!!typed&&!!back&&!back.includes(typed);
      const lead=box.value.length-box.value.trimStart().length,here=apart?new Map(box.quotes.map(q=>[q.id,back.length+1+Math.max(0,q.at-lead)])):null;
      box.clear();box.value=!typed?back:!back?typed:apart?back+'\n'+typed:back;
      if(here)for(const q of chat.quotes||[])if(here.has(q.id))q.at=here.get(q.id);
      contextState=null;placing=true;
      recall=-1;grow();scheduleDraft();flushDraft();
    }
    const n=chat?.notice;
    // A catch-all error says what actually happened underneath, so it can be acted on.
    // A failure nothing names still carries its code, so it can be looked up or reported.
    if(n?.error){
      const said=n.error==='TASK_TRANSLATION_ERROR'?copy.chatFailed:U.chatError(n.error,locale);
      const code=said===U.error('UNKNOWN_ERROR',locale)&&!n.detail?(locale==='zh-CN'?'（错误码：':' (Code: ')+U.errorDetail(n.error)+(locale==='zh-CN'?'）':')'):'';
      const shownInline=chat.messages.at(-1)?.failed===n.error&&
        (n.error==='TASK_PERMISSION_EXCEEDED'||n.error==='TASK_TRANSLATION_ERROR'||!n.detail&&!code);
      setStatus(shownInline?'':said+code+(n.detail?(locale==='zh-CN'?'（详情：':' (Details: ')+n.detail+(locale==='zh-CN'?'）':')'):''),true);
    }
    else if(n?.key)setStatus(copy[n.key]||'',false);
    // A note about the picture being added to this chat stays while an answer runs, until the question
    // it goes with is sent; another chat never shows it.
    else if(switched||ended||chat?.pending||previous?.changing||previous?.notice){const own=localNote&&localNote.chatId===chat?.id?localNote:null;if(configured&&!ready)setStatus(copy.upgrade);else setStatus(own?.text||'',!!own?.error);}
    if(chat&&(switched||!sameSnapshot(chat.taskModel,previous?.taskModel)))applyTaskModel(chat.taskModel,switched);
    loadInitialModel();
    paintContext();placing=false;paintConversationBar();controls();
    if(switched||!chat||recoveryChanged||chat.title!==previous.title||chat.url!==previous.url||chat.widen!==previous.widen||chat.pending?.id!==previous.pending?.id||
        !sameSnapshot(chat.approval,previous.approval)||messagesChanged)render();
    else if(chat.pending)paintStream();
    if(chat&&focusOnOpen){
      focusOnOpen=false;
      if(!$('messages').hidden&&document.activeElement===document.body)box.focus({preventScroll:true});
    }
    resumePreparedSend();
    if(chat&&warmWhenReady===chat.id&&document.activeElement===box)warmUp();
    if(document.hidden)reportUpdateIdle();
  }

  $('new-chat').append(icon('pen',16));$('history').append(icon('history',16));$('continue').append(icon('external',15));$('send').append(icon('up',15,2.25));

  function setStatus(text,error=false){$('status').textContent=text||'';$('status').classList.toggle('error',!!text&&error);}
  function labels(){copy=locale==='zh-CN'?zh:en;globalThis.CindySessionLink.configure({locale});document.documentElement.lang=locale;
    for(const [id,label] of [['new-chat',copy.newChat],['history',copy.history],['continue',copy.continueInCindy],['settings',copy.settings],['send',copy.send],['stop',copy.stop],['attach',copy.attach],['to-bottom',copy.toBottom]]){$(id).setAttribute('aria-label',label);$(id).title=label;}
    $('composer').dataset.drop=copy.dropImage;paintUpdate();paintContext();paintConversationBar();$('model').title=copy.chooseModel;picker?.paintTrigger();paintAct?.();paintProject?.();paintAppTask?.();paintGroupHint();}
  const sessionStatus=globalThis.CindyChatStatus.create({
    el,icon,duration,openTask:()=>$('continue').click(),
    refresh:chatId=>send({type:'sync',chatId,refreshUsage:true}),
  });
  function paintSession(){
    const model=selection&&modelData.models.find(m=>m.route?.providerId===selection.providerId&&m.route?.model===selection.modelId&&m.route?.agentKind===selection.agent);
    sessionStatus.update({chat,locale,projects:features.includes('webpage-chat-projects-v1'),visible:!$('messages').hidden,
      model:(selection&&picker?.resolveName(selection))||model?.name||selection?.label||defaultModelName,modelWindow:model?.contextWindow,
      provider:model?.provider||'',
      page:attached()?tab?.title||tab?.url:''});
  }
  function paintConversationBar(){
    paintSession();
    questionNav.update(chat);
  }
  const groupAccess={permissions:['tabGroups']},groupHintKey='cindyTabGroupHint';
  let groupHintGen=0;
  async function paintGroupHint(){
    const gen=++groupHintGen,box=$('group-hint');
    const [stored,granted]=await Promise.all([
      chrome.storage.local.get(groupHintKey).catch(()=>({})),
      chrome.permissions?chrome.permissions.contains(groupAccess).catch(()=>true):true,
    ]);
    if(gen!==groupHintGen)return;
    const show=stored?.[groupHintKey]==='pending'&&!granted;
    if(!show){box.hidden=true;box.replaceChildren();return;}
    box.setAttribute('aria-label',copy.groupHint);
    const actions=el('div','waiting-actions');
    const later=el('button','waiting-action',copy.groupHintLater),allow=el('button','waiting-action primary',copy.groupHintAllow);
    later.type=allow.type='button';later.dataset.act='group-hint-later';allow.dataset.act='group-hint-allow';
    later.onclick=()=>{groupHintGen++;box.hidden=true;chrome.storage.local.set({[groupHintKey]:'dismissed'}).catch(()=>{});};
    allow.onclick=async()=>{
      allow.disabled=true;
      const ok=await chrome.permissions.request(groupAccess).catch(()=>false);
      if(ok){groupHintGen++;box.hidden=true;return;}
      allow.disabled=false;setStatus(copy.groupDenied);
    };
    actions.append(later,allow);
    box.replaceChildren(el('span','group-hint-text',copy.groupHint),actions);
    box.hidden=false;
  }
  chrome.storage.onChanged?.addListener((changes,area)=>{if(area==='local'&&groupHintKey in changes)paintGroupHint();});
  chrome.permissions?.onAdded?.addListener(()=>paintGroupHint());
  chrome.permissions?.onRemoved?.addListener(()=>paintGroupHint());
  function grow(){$('question').refreshQuotes();paintCount();}
  function paintCount(){const n=$('question').value.length,max=Number($('question').maxLength)||4000,c=$('count');c.hidden=n<max*.8;if(c.hidden)return;c.textContent=n.toLocaleString()+' / '+max.toLocaleString();c.classList.toggle('full',n>=max);}

  // ---- Composer context: the page (removable) and a quoted passage ----
  const lastSite=item=>[...(item.timeline||[])].reverse().find(i=>i.type==='step'&&i.error==='PAGE_OUT_OF_SCOPE'&&i.site)?.site||'';
  // Only a click allows it, and only after a moment, like a step waiting for the user's OK.
  function widenCard(site){
    const box=el('div','waiting card approval widen');box.setAttribute('role','group');box.setAttribute('aria-label',copy.widenTitle.replace('{{site}}',site));
    const head=el('div','waiting-head');head.append(icon('globe',15),el('span','waiting-text',copy.widenTitle.replace('{{site}}',site)));box.append(head);
    box.append(el('div','waiting-ask',copy.widenHint));
    const actions=el('div','waiting-actions');
    const no=el('button','waiting-action',copy.widenDecline);no.type='button';no.dataset.act='widen-decline';no.onclick=()=>{no.disabled=true;send({type:'widen',chatId:chat.id,site,allow:false});};
    const yes=el('button','waiting-action primary',copy.widenAllow);yes.type='button';yes.dataset.act='widen-allow';yes.disabled=true;
    yes.onclick=()=>{if(!guardModel())return;yes.disabled=true;const model=routeFor(selection),modelName=(selection&&picker.resolveName(selection))||defaultModelName||'';send({type:'widen',chatId:chat.id,site,allow:true,question:copy.widenAsk.replace('{{site}}',site),...(model?{route:model}:{}),modelName});};
    setTimeout(()=>{if(yes.isConnected)yes.disabled=!ready;},600);
    actions.append(no,yes);box.append(actions);return box;
  }
  // ---- Quotes: pills like the app's, one line, the whole passage on hover ----
  const Q=globalThis.CindyQuotes,MAX_QUOTES=8;
  const tip=el('div','quote-tip');tip.id='quote-tip';tip.hidden=true;tip.setAttribute('role','tooltip');document.body.append(tip);
  let tipFor=null,tipTimer=null,tipAnchorTop=0;
  const quoteTexts=new WeakMap();
  function hideTip(){clearTimeout(tipTimer);tipFor=null;tip.hidden=true;}
  function showTip(chip){
    const {text,live}=quoteTexts.get(chip)||{};if(!text||!chip.isConnected)return;
    tipFor=chip;tip.replaceChildren(el('div','quote-tip-text','“'+text+'”'));if(live)tip.append(el('div','quote-tip-note',copy.pageQuote));
    tip.hidden=false;tip.scrollTop=0;
    const r=chip.getBoundingClientRect(),w=tip.offsetWidth,h=tip.offsetHeight,above=r.top-6-h>=8;
    tipAnchorTop=r.top;
    tip.style.left=Math.round(Math.max(8,Math.min(innerWidth-w-8,r.left+r.width/2-w/2)))+'px';
    tip.style.top=Math.round(above?r.top-6-h:Math.min(innerHeight-h-8,r.bottom+6))+'px';
  }
  const tipLater=(fn,ms)=>{clearTimeout(tipTimer);tipTimer=setTimeout(fn,ms);};
  tip.addEventListener('pointerenter',()=>clearTimeout(tipTimer));
  tip.addEventListener('pointerleave',()=>tipLater(hideTip,100));
  let placing=false;
  function quoteChip(text,{live=false}={}){
    const c=el('span','quote-chip'+(live?' live':'')),mark=el('span','quote-chip-icon');mark.append(icon('messageSquareQuote',14));
    c.append(mark,el('span','quote-chip-text',text.replace(/\s+/g,' ').trim()));c.setAttribute('aria-label',text);
    quoteTexts.set(c,{text,live});
    c.addEventListener('focusin',()=>{clearTimeout(tipTimer);showTip(c);});
    c.addEventListener('focusout',()=>{if(tipFor===c)hideTip();});
    c.addEventListener('pointerenter',()=>tipLater(()=>showTip(c),300));
    c.addEventListener('pointerleave',event=>{if(tip.contains(event.relatedTarget))return;tipLater(hideTip,tipFor===c?100:0);});
    return c;
  }
  // What goes with the next question: the quotes added, then what is selected on the page.
  const boxQuotes=()=>[...(chat?.quotes||[]),...(chat?.live?[{id:'live',text:chat.live,at:chat.liveAt}]:[])];
  // A quote added or removed shows at once; until the background's copy of the chat has it too, a copy
  // that arrives in between keeps the change.
  let quoteEdits=[];
  function withQuoteEdits(next){
    const at=Date.now();
    quoteEdits=quoteEdits.filter(e=>at-e.at<3000&&!(e.chatId===next.id&&(e.remove?e.id==='live'?next.live!==e.text:!next.quotes?.some(q=>q.id===e.id):next.quotes?.some(q=>q.id===e.id))));
    for(const e of quoteEdits){
      if(e.chatId!==next.id)continue;
      if(e.remove){if(e.id==='live')next.live=null;else next.quotes=(next.quotes||[]).filter(q=>q.id!==e.id);}
      else if(!next.quotes?.some(q=>q.id===e.id||q.text===e.text))next.quotes=[...(next.quotes||[]),{id:e.id,text:e.text}];
    }
  }
  function addQuote(value){
    const text=value.trim();if(!chat||!text)return;
    if(!(chat.quotes||[]).some(q=>q.text===text)){
      if((chat.quotes||[]).length>=MAX_QUOTES){setStatus(copy.quotesMax,true);$('question').focus();return;}
      const id=crypto.randomUUID();chat.quotes=[...(chat.quotes||[]),{id,text}];if(chat.live===text)chat.live=null;
      quoteEdits.push({chatId:chat.id,id,text,at:Date.now()});paintContext();send({type:'addQuote',chatId:chat.id,id,text});
    }
    $('question').focus();
  }
  // Words written around the page's selection keep it: the next selection is another quote, as in the app.
  function keepLive(){
    const text=chat?.live,chip=text&&$('question').chips.find(c=>c.dataset.quoteId==='live');
    if(!chip||(chat.quotes||[]).length>=MAX_QUOTES)return;
    const id=crypto.randomUUID();
    chip.dataset.quoteId=id;chip.classList.remove('live');quoteTexts.set(chip,{text,live:false});
    chat.quotes=[...(chat.quotes||[]),{id,text}];chat.live=null;
    quoteEdits.push({chatId:chat.id,id,text,at:Date.now()});$('question').refreshQuotes();
    paintContext();send({type:'addQuote',chatId:chat.id,id,text});
  }
  // A quote undo brought back into the box goes with the question again.
  function restoreQuote(chip){
    const text=quoteTexts.get(chip)?.text;if(!chat||!text)return;
    if((chat.quotes||[]).some(q=>q.text===text)||(chat.quotes||[]).length>=MAX_QUOTES){chip.remove();return;}
    const id=crypto.randomUUID();chip.dataset.quoteId=id;chip.classList.remove('live');quoteTexts.set(chip,{text,live:false});
    chat.quotes=[...(chat.quotes||[]),{id,text}];quoteEdits.push({chatId:chat.id,id,text,at:Date.now()});
    $('question').refreshQuotes();paintContext();send({type:'addQuote',chatId:chat.id,id,text});
  }
  // The quotes as they stand among the words of the box: new ones go in at the caret.
  function paintQuotes(quotes){
    const box=$('question'),shown=new Map(box.chips.map(c=>[c.dataset.quoteId,c])),kept=new Set(quotes.map(q=>q.id));
    let changed=false;
    for(const q of quotes){
      const live=q.id==='live',same=c=>quoteTexts.get(c)?.text===q.text&&c.classList.contains('live')===live;
      const own=shown.get(q.id);if(own&&same(own))continue;
      const before=own||[...shown].find(([id,c])=>!kept.has(id)&&quoteTexts.get(c)?.text===q.text)?.[1];
      const c=quoteChip(q.text,{live});c.dataset.quoteId=q.id;
      const x=iconButton('quote-close','x',copy.removeQuote,12);x.tabIndex=-1;x.onclick=()=>removeQuote(c.dataset.quoteId);c.append(x);
      if(before){shown.delete(before.dataset.quoteId);c.contentEditable='false';before.replaceWith(c);}
      else box.insertQuote(c,Number.isInteger(q.at)?q.at:placing?0:undefined);
      changed=true;
    }
    for(const id of shown.keys())if(!kept.has(id)){box.removeQuote(id);changed=true;}
    box.refreshQuotes();
    if(changed&&!placing&&box.value)scheduleDraft();
  }
  function removeQuote(id,{typed=false}={}){
    if(!chat)return;
    quoteEdits=quoteEdits.filter(e=>!(e.chatId===chat.id&&e.id===id));
    quoteEdits.push({chatId:chat.id,id,remove:true,text:id==='live'?chat.live:'',at:Date.now()});
    if(id==='live')chat.live=null;else chat.quotes=(chat.quotes||[]).filter(q=>q.id!==id);
    hideTip();paintContext();send({type:'removeQuote',chatId:chat.id,id});if(!typed)$('question').focus();
  }
  let contextState=null,queueState=null;
  function composerShots(){
    const ready=chat?.shots||[],job=imageJobs.get(chat?.id);
    if(!job)return ready;
    const shots=ready.filter(r=>!job.pending.some(s=>s.id===r.id));
    for(const s of job.pending){
      if(s.removed)continue;
      shots.push(ready.find(r=>r.id===s.id)||{id:s.id,kind:s.kind,pending:true,thumb:s.thumb});
    }
    return shots;
  }
  function setBrief(enabled){
    if(!attached()&&!chat?.tabs?.length)return;
    cancelDelayedSend();menu.close();
    if(!send({type:'brief',chatId:chat.id,tabId:tab.id,url:tab.url,enabled}))setStatus(copy.reconnecting,true);
    $('question').focus({preventScroll:true});
  }
  function previewPages(){
    if(!chat||!tab||!ready||(!attached()&&!chat.tabs?.length))return;
    cancelDelayedSend();menu.close();picker.close();
    pagePreview.open({chatId:chat.id,tabId:tab.id,url:tab.url},copy);
  }
  function paintContext(){
    const shots=composerShots();
    const quotes=boxQuotes();
    const state=[chat?.id,locale,quotes,shots,chat?.tabs,chat?.sites,chat?.brief,tab?.id,tab?.url];
    if(chat?.detached)send({type:'detach',chatId:chat.id,detached:false});
    const question=$('question'),label=chat?.messages.length||chat?.pending?copy.askMore:attached()?copy.ask:copy.askAny;
    if(question.placeholder!==label){question.placeholder=label;question.setAttribute('aria-label',label);}
    paintQueue();
    if(sameSnapshot(contextState,state))return;
    contextState=state;
    const row=$('context'),oldCount=row.childElementCount;
    row.replaceChildren();
    paintQuotes(quotes);
    if(!tip.hidden&&!tipFor?.isConnected)hideTip();
    if(chat?.brief&&(attached()||chat.tabs?.length)){
      const c=el('div','chip page-brief');c.title=copy.briefHint;
      const x=iconButton('chip-close','x',chat.tabs?.length?copy.useText:copy.removeBrief,12);x.onclick=()=>setBrief(false);
      const button=el('button','preview-link',chat.tabs?.length?copy.allBriefLabel:copy.briefLabel);
      button.type='button';button.title=copy.preview;button.prepend(icon('eye',14));button.onclick=previewPages;
      c.append(button,x);row.append(c);
    }
    // Pictures go with the question in the order they were added, so several are numbered.
    shots.forEach((shot,i)=>{
      const upload=shot.kind==='upload',label=(upload?copy.imageLabel:copy.shotLabel)+(shots.length>1?' '+(i+1):'');
      const c=el('div','chip shot');c.title=label;
      const preview=el('button','chip-preview');preview.type='button';preview.setAttribute('aria-label',copy.previewImage+' · '+label);
      const mark=el('span','chip-icon');
      if(shot.pending){
        c.setAttribute('aria-busy','true');c.title=copy.imagePreparing;
        preview.disabled=true;preview.setAttribute('aria-label',copy.imagePreparing+' · '+label);
      }
      if(shot.thumb){
        const img=el('img','shot-thumb');img.alt='';img.src='data:image/jpeg;base64,'+shot.thumb;mark.append(img);
      }else mark.append(icon('image',14));
      preview.append(mark,el('span','chip-text',label));
      preview.onclick=()=>openImageLightbox('data:image/jpeg;base64,'+shot.thumb,label,shot.id);
      c.append(preview);
      const x=iconButton('chip-close','x',(upload?copy.removeImage:copy.removeShot)+(shots.length>1?' '+(i+1):''),12);
      x.onclick=()=>{
        cancelDelayedSend();
        if(localNote?.chatId===chat.id){localNote=null;setStatus('');}
        const item=imageJobs.get(chat.id)?.pending.find(p=>p.id===shot.id);
        if(item){item.removed=true;paintContext();}
        if(!shot.pending||item?.sent)send({type:'unshot',chatId:chat.id,id:shot.id});
        $('question').focus({preventScroll:true});
      };
      c.append(x);row.append(c);
    });
    for(const t of chat?.tabs||[]){
      const c=el('div','chip tab');c.title=t.url;const mark=el('span','chip-icon');
      if(/^(https?:|data:image\/)/.test(t.favicon||'')){const img=el('img','favicon');img.alt='';img.src=t.favicon;img.onerror=()=>mark.replaceChildren(icon('window',13));mark.append(img);}else mark.append(icon('window',13));
      c.append(mark,el('span','chip-text',t.title));
      const x=iconButton('chip-close','x',copy.removeTab,12);x.onclick=()=>send({type:'tabs',chatId:chat.id,tabs:chat.tabs.filter(o=>o.id!==t.id)});c.append(x);row.append(c);
    }
    // Other sites the user let this chat work on; each can be taken back.
    for(const site of chat?.sites||[]){
      const c=el('div','chip site');c.title=copy.scopeSite.replace('{{site}}',site);const mark=el('span','chip-icon');mark.append(icon('globe',13));
      c.append(mark,el('span','chip-text',copy.scopeSite.replace('{{site}}',site)));
      const x=iconButton('chip-close','x',copy.scopeRemove.replace('{{site}}',site),12);x.onclick=()=>send({type:'unwiden',chatId:chat.id,site});c.append(x);row.append(c);
    }
    row.hidden=!row.childElementCount;
    grow();
    if(row.childElementCount>oldCount)row.scrollTop=row.scrollHeight;
  }
  // Questions sent while an answer is being written wait here, in order.
  // Paused (after Stop, a failure, a restart, or a page change), they wait for the user to go on.
  let queueSeen=new Set();
  function paintQueue(){
    const state=[chat?.id,locale,chat?.queue,chat?.queuePaused,chat?.appQueue];
    if(sameSnapshot(queueState,state))return;
    queueState=state;
    const box=$('queue'),known=queueSeen;box.replaceChildren();queueSeen=new Set();
    const entering=(row,id)=>{const key=chat.id+':'+id;queueSeen.add(key);if(!known.has(key))row.classList.add('enter');};
    const paused=chat?.queuePaused&&chat.queue?.length?chat.queuePaused:null;
    if(paused){
      const head=el('div','queue-paused');head.append(el('span','queue-paused-text',copy.queuePaused[paused]||''));
      const go=el('button','queue-resume',paused==='pageChanged'?copy.queueResumeHere:copy.queueResume);go.type='button';go.onclick=()=>send({type:'resumeQueue',chatId:chat.id});
      head.append(go);box.append(head);
    }
    (chat?.queue||[]).forEach((item,index,queue)=>{
      const label=queue.length>1?copy.queued+' '+(index+1)+'/'+queue.length:copy.queued;
      const row=el('div','queued'+(paused?' paused':''));entering(row,item.id);row.append(el('span','queued-label',label));
      const text=el('span','queued-text');text.append(el('span','queued-question',globalThis.CindySessionLink.plain(item.question)));
      const notes=[item.page?copy.queueFor.replace('{{title}}',item.page.title||item.page.url):'',item.lostImages?copy.queueImagesLost:''].filter(Boolean);
      if(notes.length)text.append(el('span','queued-note',notes.join(' · ')));
      row.append(text);row.title=item.question;
      const editBtn=iconButton('queued-action queued-edit','pen',copy.editQueued,12);editBtn.onclick=()=>{flushDraft();send({type:'editQueue',chatId:chat.id,id:item.id,draft:$('question').value,quoteAt:quotePlaces()});$('question').focus();};
      const x=iconButton('chip-close','x',copy.removeQueued,12);x.onclick=()=>send({type:'unqueue',chatId:chat.id,id:item.id});row.append(editBtn,x);box.append(row);
    });
    (chat?.appQueue||[]).forEach((item,index,queue)=>{
      const label=item.consuming?copy.appQueueConsuming:queue.length>1?copy.appQueuedAt.replace('{{n}}',item.position):copy.appQueuedTag;
      const row=el('div','queued app-queued');entering(row,item.id);row.append(el('span','queued-label',label));
      const text=el('span','queued-text');text.append(el('span','queued-question',globalThis.CindySessionLink.plain(item.text)));
      row.append(text);row.title=item.text;
      box.append(row);
    });
    box.hidden=!box.childElementCount;
    if(paused)box.scrollTop=0;
  }

  // ---- Messages ----
  // A button inside an answer asks its question the same way the box does; the draft in the box is kept.
  const sendFromAnswer=async text=>{if(!chat||!ready||!text.trim()||text.length>4000||(chat.pending&&(chat.queue?.length||0)>=5))return false;return ask({question:text.trim(),keepDraft:true});};
  const markdownOptions=stateKey=>({copyLabel:copy.copy,copiedLabel:copy.copied,icon:name=>icon(name,14),locale,stateKey,send:sendFromAnswer,call:callPlugin});
  const markdown=(text,stateKey)=>globalThis.CindyMarkdown.render(text,markdownOptions(stateKey));
  // Pictures, videos and sounds an answer refers to live on Cindy's computer: the background reads
  // them through Cindy, long ones piece by piece.
  const mediaWaiters=new Map(),callWaiters=new Map(),shotFullWaiters=new Map();
  const readShotFull=(shotId,chatId)=>new Promise(resolve=>{
    const id=crypto.randomUUID();
    const done=m=>{clearTimeout(timer);shotFullWaiters.delete(id);resolve(m?.base64||null);};
    const timer=setTimeout(()=>done(null),3000);
    shotFullWaiters.set(id,done);
    if(!send({type:'shotFull',id,chatId,shotId}))done(null);
  });
  function openImageLightbox(src,alt='',shotId=null){
    if(!src)return;
    for(const d of document.querySelectorAll('dialog.md-lightbox'))d.close();
    const dialog=el('dialog','md-lightbox');
    const close=el('button','md-lightbox-close','×');close.type='button';close.setAttribute('aria-label',copy.closePreview);
    const wrap=el('div'),img=el('img');img.alt=alt||'';img.src=src;
    wrap.append(img);dialog.append(close,wrap);
    const finish=()=>{if(dialog.open)dialog.close();};
    close.onclick=finish;
    dialog.onclick=e=>{if(e.target===dialog||e.target===wrap)finish();};
    dialog.onclose=()=>dialog.remove();
    document.body.append(dialog);
    if(typeof dialog.showModal==='function')dialog.showModal();else dialog.setAttribute('open','');
    if(shotId&&chat){
      const chatId=chat.id;
      readShotFull(shotId,chatId).then(base64=>{if(base64&&dialog.isConnected)img.src='data:image/jpeg;base64,'+base64;});
    }
  }
  const readPiece=(url,offset,chatId,file=false)=>new Promise(resolve=>{
    const id=crypto.randomUUID();
    const done=m=>{clearTimeout(timer);mediaWaiters.delete(id);resolve(m);};
    const timer=setTimeout(()=>done({again:true}),30000);
    mediaWaiters.set(id,done);
    if(!send({type:'media',id,chatId,url,offset,...(file?{file:true}:{})}))done({again:true});
  });
  const loadMedia=async(url,progress)=>{
    if(!chat)return undefined;
    const chatId=chat.id,pieces=[];let offset=0,lost=0;
    for(;;){
      const piece=await readPiece(url,offset,chatId);
      if(chat?.id!==chatId)return null;
      // Only the link to Cindy failed: the same piece is asked for again.
      if(!piece?.data){
        if(piece&&!piece.again||++lost>3)return null;
        await new Promise(resolve=>setTimeout(resolve,lost*2000));continue;
      }
      if(/^image\//.test(piece.mimeType))return {url:`data:${piece.mimeType};base64,${piece.data}`,mimeType:piece.mimeType};
      pieces.push(Uint8Array.from(atob(piece.data),c=>c.charCodeAt(0)));
      if(piece.nextOffset===undefined)return {url:URL.createObjectURL(new Blob(pieces,{type:piece.mimeType})),mimeType:piece.mimeType};
      offset=piece.nextOffset;progress?.(Math.min(99,Math.round(offset/(piece.size||offset)*100)));
    }
  };
  const answerFiles=globalThis.CindyAnswerFiles.create({
    el,icon,iconButton,words:()=>copy,canRead:()=>features.includes('task-files-v1'),scope:()=>chat?.id,readPiece,
    openTask:()=>{if(chat&&!send({type:'continue',chatId:chat.id}))setStatus(copy.reconnecting,true);},
    openTab:page=>chrome.tabs.create({url:chrome.runtime.getURL(page)}).catch(()=>{}),
  });
  // A button in an answer that runs a plugin tool: Cindy runs it, asking you there if the task requires it.
  const callPlugin=request=>new Promise(resolve=>{
    if(!chat){resolve({ok:false,message:''});return;}
    const id=crypto.randomUUID(),timer=setTimeout(()=>{callWaiters.delete(id);resolve({ok:false,message:''});},360000);
    callWaiters.set(id,m=>{clearTimeout(timer);callWaiters.delete(id);resolve(m.error==='UPDATE_CINDY'?{ok:false,message:copy.upgrade}:m.outcome);});
    send({type:'call',chatId:chat.id,id,call:request});
  });
  // Your message bubble keeps the colour chosen in Cindy, or the one chosen here.
  let appBubble='default',ownBubble='follow';
  const bubbleDark=matchMedia('(prefers-color-scheme: dark)');
  function paintBubble(){
    const core=globalThis.CindyRichCore,root=document.documentElement;
    const preference=core.parseUserBubblePreference(ownBubble==='follow'?appBubble:ownBubble);
    if(preference==='default'&&!root.style.getPropertyValue('--sp-user-bg'))return;
    const style=preference==='default'?null:getComputedStyle(root);
    const roles=style?style.getPropertyValue('--sp-bubble-roles').trim().split(/\s+/).filter(v=>/^#[0-9a-f]{6}$/i.test(v)):[];
    const colors=core.resolveUserBubbleColors(preference,bubbleDark.matches?'dark':'light',roles);
    // Quote pills in your bubble take a shade between its fill and outline, as in the app.
    const chip=colors?core.userBubbleChipColors(colors):null;
    for(const [name,value] of [['--sp-user-bg',colors?.background],['--sp-user-border',colors?.border],['--sp-user-text',colors?.foreground],['--sp-user-chip',chip?.background],['--sp-user-chip-border',chip?.border]])
      if(value)root.style.setProperty(name,value);else root.style.removeProperty(name);
  }
  const setBubble=value=>{ownBubble=value;paintBubble();chrome.storage?.local?.set({cindyUserBubble:value})?.catch?.(()=>{});};
  const FONT_MIN=12,FONT_MAX=18,FONT_DEFAULT=15;
  const parseFontSize=v=>{const n=Number(v);return Number.isInteger(n)&&n>=FONT_MIN&&n<=FONT_MAX?n:FONT_DEFAULT;};
  let ownFontSize=FONT_DEFAULT;
  function paintFontSize(){
    const root=document.documentElement.style;
    root.setProperty('--sp-font-size',ownFontSize+'px');
    root.setProperty('--sp-font-delta',(ownFontSize-FONT_DEFAULT)+'px');
  }
  const setFontSize=value=>{ownFontSize=parseFontSize(value);paintFontSize();chrome.storage?.local?.set({cindyFontSize:ownFontSize})?.catch?.(()=>{});};
  chrome.storage?.onChanged?.addListener((changes,area)=>{
    if(area!=='local')return;
    if(changes.cindyUserBubble){ownBubble=changes.cindyUserBubble.newValue||'follow';paintBubble();}
    if(changes.cindyFontSize){ownFontSize=parseFontSize(changes.cindyFontSize.newValue);paintFontSize();}
  });
  bubbleDark.addEventListener?.('change',paintBubble);
  window.addEventListener('focus',()=>{
    send({type:'bubble'});globalThis.CindyMarkdown.retryMedia();
    if(chat?.inCindy&&!chat.pending)scheduleSync(true);
    if(connectError&&port&&!configWaiters.length)checkConnection();
  });
  let stuck=true,unreadReply=false,picked=null;
  function followLayout(list){
    if(!stuck||readingPosition.pending)return false;
    const range=document.getSelection();
    if(range&&!range.isCollapsed&&list.contains(range.anchorNode))stuck=false;
    return stuck;
  }
  globalThis.CindyMarkdown.configure({openTask:()=>{if(chat)send({type:'continue',chatId:chat.id});},loadMedia,changed:()=>{
    const list=$('messages');
    if(followLayout(list))list.scrollTop=list.scrollHeight;
    paintToBottom();
  }});
  setInterval(()=>{if(!document.hidden&&port)globalThis.CindyMarkdown.retryMedia();},60000);
  const titleWaiters=new Map();
  globalThis.CindySessionLink.configure({
    open:href=>{if(!send({type:'openLink',chatId:chat?.id,href}))setStatus(copy.reconnecting,true);},
    title:href=>new Promise(resolve=>{
      const id=crypto.randomUUID(),done=value=>{clearTimeout(timer);titleWaiters.delete(id);resolve(value);},timer=setTimeout(()=>done(''),15000);
      titleWaiters.set(id,done);if(!send({type:'linkTitle',id,href}))done('');
    }),
  });
  let streamNode=null;
  function copyButton(text){
    const c=iconButton('icon-button','copy',copy.copy,14);
    c.onclick=async()=>{try{await navigator.clipboard.writeText(globalThis.CindyRichAnswer?.text(text)??text);c.replaceChildren(icon('check',14));c.title=copy.copied;c.classList.add('done');setTimeout(()=>{c.replaceChildren(icon('copy',14));c.title=copy.copy;c.classList.remove('done');},1500);}catch{}};
    return c;
  }
  const {sameSnapshot,askedInApp,answeredQuestion,questionStep,narration}=globalThis.CindyChatView;
  const messageList=globalThis.CindyChatView.create({list:$('messages'),messageRow,updateTurnAction,approvalCard});
  let shownFor=null,emptyState=null;
  const previous=iconButton('to-previous','up','',15);
  previous.hidden=true;
  $('messages').before(previous);
  $('messages').tabIndex=0;
  const resetPrevious=globalThis.CindyChatView.previousQuestion($('messages'),previous,()=>copy.previousQuestion);
  const questionNav=globalThis.CindyQuestionNav.create({
    list:$('messages'),trigger:$('question-index'),icon,words:()=>copy,
    onJump:()=>{readingPosition.cancel();resetPrevious();stuck=false;hideTip();hidePicked();},
  });
  const measureQuestions=new ResizeObserver(entries=>{
    let changed=false;
    for(const {target,contentRect} of entries){
      if(!target.isConnected||!contentRect.width)continue;
      const body=target.parentElement,toggle=body.nextElementSibling;
      const long=Math.round(contentRect.height/parseFloat(getComputedStyle(target).lineHeight))>14;
      if(long===!toggle.hidden)continue;
      toggle.hidden=!long;
      body.classList.toggle('clamped',long&&toggle.getAttribute('aria-expanded')!=='true');
      changed=true;
    }
    if(changed){
      const list=$('messages');
      if(followLayout(list))list.scrollTop=list.scrollHeight;
      if(picked){
        const aligned=readPicked();
        if(aligned?.text===picked.text)showPicked(aligned);
        else hidePicked();
      }
      paintToBottom();
    }
  });
  function resetMessages(){
    progressViews.get(streamNode)?.reveal.cancel();
    resetPrevious();measureQuestions.disconnect();
    clearInterval(elapsedTimer);elapsedNode=streamNode=null;
    messageList.reset();workOpen.clear();hideTip();rhythm.hide();
  }
  const nearEnd=globalThis.CindyReadingPosition.atBottom;
  const followingTail=list=>followLayout(list)&&globalThis.CindyReadingPosition.canFollow(list);
  function render(){
    const list=$('messages'),switched=shownFor!==chat?.id;
    if(switched){
      readingPosition.cancel();resetMessages();emptyState=null;shownFor=chat?.id;
    }
    if(!chat?.messages.length&&!chat?.pending){
      const state=[attached(),tab?.url,tab?.title,openShortcut,locale,ready,configured,connectError,chat?.appTask,chat?.appLoading];
      if(sameSnapshot(state,emptyState))return;
      if(!switched)resetMessages();
      emptyState=state;
      $('to-bottom').hidden=true;stuck=true;
      if(chat?.appTask&&!connectError){
        const box=el('div','empty app-task-empty');box.append(el('p','empty-lead',chat.appLoading?copy.appLoading:copy.appEmpty));
        list.replaceChildren(box);rhythm.releaseDetached();return;
      }
      const withPage=attached(),box=el('div','empty'),mark=el('img','empty-mark');mark.alt='';mark.src='icons/mark-48.png';
      const lead=el('p','empty-lead',withPage?tab.title?.trim()||copy.emptyBody:pageHint()||copy.emptyBodyAny);
      if(withPage)lead.title=lead.textContent;
      box.append(mark,el('h1',undefined,withPage?copy.emptyTitle:copy.emptyTitleAny),lead);
      if(connectError||(configured&&!ready)){
        const card=el('div','connect-card');
        card.append(el('div','connect-card-title',connectError?copy.connectGuideTitle:copy.upgradeGuideTitle),el('p','connect-card-body',connectError?copy.connectGuideBody:copy.upgradeGuideBody));
        const actions=el('div','connect-card-actions');
        const openBtn=el('button','waiting-action primary',copy.openCindy);openBtn.type='button';openBtn.onclick=()=>chrome.tabs.create({url:'cindy://plugins/my-browser'}).catch(()=>{});
        const retryBtn=el('button','waiting-action',copy.recheckConnection);retryBtn.type='button';
        retryBtn.onclick=()=>retryConnection(retryBtn);
        actions.append(openBtn,retryBtn);card.append(actions);box.append(card);
      }
      // Suggested questions sit together in one card, like the app's quick starts; the send arrow shows on the one under the pointer.
      if(withPage&&!connectError&&(!configured||ready)){
        const suggestions=el('div','suggestions');
        copy.suggest[pageKind(tab.url)].forEach((text,i)=>{
          const b=el('button','suggestion');b.type='button';b.disabled=!ready;
          const go=el('span','suggestion-go');go.append(icon('up',12,2.25));
          b.append(icon(['sparkle','list','help'][i],15),el('span','suggestion-text',text),go);
          b.onclick=()=>{flushDraft();ask({question:text,keepDraft:true});$('question').focus();};
          suggestions.append(b);
        });
        box.append(suggestions);
      }
      // Like Claude for Chrome, the empty panel says how to bring it back: the shortcut Chrome assigned.
      const foot=el('div','empty-foot');
      if(withPage)foot.append(el('p','privacy',copy.privacy));
      if(openShortcut){const [before,after]=copy.shortcutHint.split('{{keys}}'),hint=el('p','shortcut-hint');hint.append(before,el('kbd',undefined,openShortcut),after);foot.append(hint);}
      if(foot.childElementCount)box.append(foot);
      list.replaceChildren(box);rhythm.releaseDetached();return;
    }
    const follow=switched||!!emptyState||followingTail(list);
    emptyState=null;
    const before=[...list.children],anchor=before.at(-1),top=anchor?.getBoundingClientRect().top;
    const nextStream=messageList.update(chat,{locale,ready,askedOn:copy.askedOn,animate:!switched,live:liveTurn()});
    rhythm.releaseDetached();
    if(nextStream!==streamNode){
      const view=progressViews.get(streamNode);
      if(!view?.handedOver)view?.reveal.cancel();
      clearInterval(elapsedTimer);elapsedNode=null;streamNode=nextStream;
    }
    if(editor&&!editor.form.isConnected)editor.close(false);
    if(tipFor&&!tipFor.isConnected)hideTip();
    rhythm.hide();
    if(streamNode)paintStream(follow);
    else if(follow)list.scrollTop=list.scrollHeight;
    if(follow&&!switched)glideRows(list,before,anchor,top);
    stuck=follow;
    if(switched&&readingPosition.restore(shownFor))stuck=!readingPosition.pending&&nearEnd(list);
    paintToBottom();
  }

  let editor=null;
  function editQuestion(row,button,retry=null){
    if(!chat||chat.pending||editor)return;
    cancelDelayedSend();
    if(chat.queue.length){setStatus(copy.editQueuedFirst,true);return;}
    const item=chat.messages.findLast(m=>m.role==='user'),available=chat.editAvailability;
    if(!item||!available||chat.approval){setStatus(copy.editChanged,true);return;}
    const form=el('form','composer turn-edit'),box=globalThis.CindyComposerInput.create(el('div'),{onRemove:id=>{retained.quotes=retained.quotes.filter(i=>'q'+i!==id);hideTip();},onRestore:chip=>{retained.quotes=[...retained.quotes,Number(chip.dataset.quoteId.slice(1))].sort((a,b)=>a-b);},onTitled:()=>size()}),context=el('div','context');
    form.dataset.chatCopyExclude='';
    box.value=retry?.question??item.text;box.maxLength=$('question').maxLength;box.setAttribute('aria-label',copy.edit);
    const retained={quotes:[],images:[],tabs:[]};
    let missing=false;
    const attach=(kind,i,chip,label)=>{
      if(retry&&!retry[kind].includes(i))return;
      retained[kind].push(i);
      const remove=iconButton('chip-close','x',label,12);
      remove.onclick=()=>{
        retained[kind]=retained[kind].filter(index=>index!==i);
        hideTip();chip.remove();context.hidden=!context.childElementCount;box.focus();
      };
      chip.append(remove);context.append(chip);
    };
    item.quotes?.forEach((text,i)=>{
      if(retry&&!retry.quotes.includes(i))return;
      retained.quotes.push(i);
      const chip=quoteChip(text),drop=()=>{retained.quotes=retained.quotes.filter(index=>index!==i);hideTip();box.removeQuote('q'+i);box.focus();};
      chip.dataset.quoteId='q'+i;
      const x=iconButton('quote-close','x',copy.removeQuote,12);x.tabIndex=-1;x.onclick=drop;chip.append(x);
      box.insertQuote(chip,(retry?retry.quoteAt?.[retry.quotes.indexOf(i)]:item.quoteAt?.[i])||0);
    });
    item.shots?.forEach((shot,i)=>{
      if(!available.images[i]){missing=true;return;}
      const chip=el('div','chip shot'),preview=el('button','chip-preview'),img=el('img','shot-thumb');
      const upload=shot.kind==='upload',label=upload?copy.imageLabel:copy.shotLabel;
      preview.type='button';img.src='data:image/jpeg;base64,'+shot.thumb;img.alt='';
      preview.append(img,el('span','chip-text',label));preview.onclick=()=>openImageLightbox(img.src,label);
      chip.append(preview);attach('images',i,chip,upload?copy.removeImage:copy.removeShot);
    });
    item.tabs?.forEach((t,i)=>{
      if(i>=available.tabs){missing=true;return;}
      const chip=el('div','chip tab');chip.title=t.url;
      chip.append(icon('window',13),el('span','chip-text',t.title));attach('tabs',i,chip,copy.removeTab);
    });
    context.hidden=!context.childElementCount;
    const actions=el('div','turn-edit-actions'),cancel=el('button','waiting-action',copy.cancelEdit),submit=el('button','waiting-action primary',copy.resendEdit);
    cancel.type='button';submit.type='submit';actions.append(cancel,submit);
    form.append(context,box);
    if(missing)form.append(el('div','turn-edit-hint missing',copy.editMissing));
    form.append(el('div','turn-edit-hint',copy.editHint),actions);
    const size=()=>{
      submit.disabled=!box.value.trim()||box.value.length>box.maxLength||box.readOnly;
    };
    const places=()=>{const text=box.value,lead=text.length-text.trimStart().length,max=text.trim().length;return box.quotes.map(q=>Math.min(max,Math.max(0,q.at-lead)));};
    const close=focus=>{
      hideTip();form.remove();row.classList.remove('editing');editor=null;
      if(focus)button.focus({preventScroll:true});
    };
    editor={form,close,cancel,unlock(){box.readOnly=false;cancel.disabled=false;size();}};
    cancel.onclick=()=>close(true);
    form.onkeydown=e=>{
      if(e.isComposing||e.keyCode===229)return;
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();cancel.click();}
      if(e.target===box&&e.key==='Enter'&&!e.shiftKey){
        e.preventDefault();e.stopPropagation();if(!e.repeat&&!submit.disabled)form.requestSubmit();
      }
    };
    box.oninput=size;
    form.onsubmit=e=>{
      e.preventDefault();
      if(submit.disabled||!form.isConnected)return;
      if(!ready||chat.changing){setStatus(chat.changing&&!chat.checkingSettings?copy.savingChat:copy.reconnecting,true);return;}
      if(!guardModel())return;
      const model=routeFor(selection),modelName=(selection&&picker.resolveName(selection))||defaultModelName||'';
      flushDraft();
      if(!send({type:'revise',chatId:chat.id,url:chat.url,count:chat.messages.length,at:item.at,original:item.text,
        question:box.value.trim(),...retained,quoteAt:places(),...(model?{route:model}:{}),modelName})){setStatus(copy.reconnecting,true);return;}
      submit.disabled=cancel.disabled=box.readOnly=true;
      $('messages').scrollTop=$('messages').scrollHeight;
      $('question').focus({preventScroll:true});
    };
    row.classList.add('editing');row.append(form);size();
    box.focus({preventScroll:true});box.setSelectionRange(box.value.length,box.value.length);
    form.scrollIntoView({block:'nearest'});
  }

  function updateTurnAction(row,user,enabled){
    const actions=row.querySelector(user?':scope > .turn-actions':':scope > .meta');
    if(!actions)return;
    const current=actions.querySelector('.turn-action');
    if(!enabled){current?.remove();return;}
    if(current){current.disabled=!user&&!ready;return;}
    const button=iconButton('icon-button turn-action',user?'pen':'refresh',user?copy.edit:copy.regenerate,14);
    button.disabled=!user&&!ready;
    button.onclick=user?()=>editQuestion(row,button):()=>ask({regenerate:true});
    actions.insertBefore(button,actions.querySelector(':scope > :not(.icon-button)'));
  }

  // A question's words with its quotes where they were placed; those without a place come first.
  function fillQuestion(content,text,quotes=[],at=[]){
    let from=0,run=null;
    const words=to=>{if(to<=from)return;const part=quotes.length?el('span'):content;globalThis.CindyChatView.linkQuestion(part,text.slice(from,to));if(part!==content)content.append(part);from=to;run=null;};
    quotes.forEach((quote,i)=>{
      words(at[i]||0);
      if(!run){run=el('span','user-quotes');run.dataset.chatCopyExclude='';content.append(run);}
      const chip=quoteChip(quote);chip.tabIndex=0;run.append(chip);
    });
    words(text.length);
  }
  function messageRow(item,index,last,fresh,from){
      if(item.role==='user'){
        const row=el('div','turn user'+(fresh?' fresh':'')),p=el('div','message user');
        row.dataset.selectionQuoteScope='';
        const quoted=item.quotes||(item.quote?[item.quote]:[]);
        const pictures=item.shots||(item.shot?[item.shot]:[]);
        if(pictures.length){const box=el('div','user-shots'+(pictures.length>1?' several':''));for(const shot of pictures){const img=el('img','user-shot');const alt=shot.kind==='upload'?copy.withImage:copy.withShot;img.alt=alt;img.title=copy.previewImage;img.src='data:image/jpeg;base64,'+shot.thumb;img.tabIndex=0;img.setAttribute('role','button');img.onclick=()=>openImageLightbox(img.src,alt);img.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openImageLightbox(img.src,alt);}};box.append(img);}p.append(box);}
        else if(item.pictures?.length){
          const box=el('div','user-shots'+(item.pictures.length>1?' several':''));
          for(const url of item.pictures)box.append(globalThis.CindyMarkdown.picture(url,copy.withImage));
          p.append(box);
        }
        const body=el('div','user-text'),content=el('div','user-content');
        body.hidden=!item.text&&!quoted.length;
        const answer=answeredQuestion(item,chat.messages[index-1]);
        if(answer){
          const question=el('div','answered-question',answer.question),choice=el('div','answered-choice');
          choice.append(icon('check',15),el('span',undefined,answer.answer));
          content.append(question,choice);
        }else fillQuestion(content,item.text,quoted,item.quoteAt);
        body.dataset.selectionQuoteBody='';body.append(content);p.append(body);
        const more=el('button','show-more');more.type='button';more.hidden=true;more.dataset.chatCopyExclude='';
        const show=expanded=>{
          more.setAttribute('aria-expanded',String(expanded));
          more.replaceChildren(expanded?copy.collapseQuestion:copy.expandQuestion,icon('down',13));
          body.classList.toggle('clamped',!expanded&&!more.hidden);
        };
        show(false);
        more.onclick=()=>{
          const list=$('messages'),offset=row.getBoundingClientRect().top-list.getBoundingClientRect().top;
          const expand=more.getAttribute('aria-expanded')!=='true';
          show(expand);
          if(!expand&&offset<0)list.scrollTop+=offset-8;
          stuck=nearEnd(list);paintToBottom();
        };
        p.append(more);measureQuestions.observe(content);
        if(item.page?.brief&&item.page.kind){
          const t=el('div','user-tabs');t.title=item.page.title;
          t.append(icon('list',12),el('span',undefined,copy.briefKinds[item.page.kind]||copy.briefLabel));p.append(t);
        }
        if(item.tabs?.length){const t=el('div','user-tabs');t.title=item.tabs.map(x=>x.title+(x.kind?' · '+copy.briefKinds[x.kind]:'')).join('\n');t.append(icon('window',12),el('span',undefined,copy.withTabs.replace('{{n}}',item.tabs.length)));p.append(t);}
        const actions=el('div','turn-actions');actions.append(copyButton(item.text));
        if(item.inCindy&&!chat.appTask)actions.append(el('span','tag',copy.inCindy));
        row.append(p,actions);
        for(const added of item.steers||[]){
          const extra=el('div','message user');const words=el('div','user-text');fillQuestion(words,added.text,added.quotes,added.quoteAt);extra.append(words);
          const tags=el('div','turn-actions');tags.append(copyButton(added.text),el('span','tag app-delivery steer',copy.appSteerTag));
          row.append(extra,tags);
        }
        const steered=item.appDelivery==='steer';
        if(item.appSent&&(item.appQueued||steered)){
          const line=el('div','app-line'),said=item.appQueued?item.appQueuePos>1?copy.appQueuedAt.replace('{{n}}',item.appQueuePos):copy.appQueuedTag:copy.appSteerTag;
          line.title=item.appSteerFallback?copy.appSteerFallback:item.appQueued?copy.appQueuedNote:copy.appSteered;
          line.append(icon(item.appQueued?'clock':'check',12),el('span',undefined,said));p.after(line);
        }
        return row;
      }
      const p=el('div','message assistant');if(fresh)p.dataset.fresh=from?.live&&progressViews.get(streamNode)?.preview?'kept':'new';p.dataset.selectionQuoteScope='';
      const work=timelineOf(item),liveInCindy=item.running&&work.length>0;
      if(liveInCindy){
        const time=el('span','elapsed',elapsed(item)),group=workGroup(work,{key:'c'+item.cindyId,label:copy.working,live:true,time});p.append(group);
        const placeTail=()=>{p.querySelector(':scope > .work-tail')?.remove();const tail=group.open?null:workTail(work);if(tail)group.after(tail);};
        placeTail();group.addEventListener('toggle',placeTail);
        const tick=setInterval(()=>{if(!time.isConnected){clearInterval(tick);return;}time.textContent=elapsed(item);},1000);
      }else if(hasWorkDetails(work)){
        const label=Number.isFinite(item.worked)?copy.worked.replace('{{duration}}',duration(item.worked)):copy.workDetails;
        p.append(workGroup(work,{key:'m'+item.at,label,history:!last}));
      }else if(work.length===1&&work[0].type==='elapsed'&&!item.running){
        const line=el('div','work-interval work-duration');
        line.dataset.chatCopyExclude='';
        line.append(el('span','work-glyph'),el('span','work-label',copy.worked.replace('{{duration}}',duration(work[0].ms))));
        p.append(line);
      }
      if(item.text&&!liveInCindy){const body=keptBody(item,from)||markdown(item.text,chat.id+':'+(item.cindyId||item.at||index));body.dataset.selectionQuoteBody='';p.append(body);}
      if(item.files?.length&&!item.running)p.append(answerFiles.cards(item.files));
      if(last&&askedInApp(item)&&!item.failed&&!item.stopped&&!item.running){
        const section=el('div','question-link'),go=el('button','waiting-action primary',copy.openQuestion);
        section.dataset.chatCopyExclude='';go.type='button';go.append(icon('external',13));
        go.onclick=()=>{
          if(!chat?.canContinue||$('continue').disabled)return;
          go.disabled=true;$('continue').click();
        };
        section.append(go,el('span',undefined,copy.answerSync));p.append(section);
      }
      if(item.truncated)p.append(el('div','turn-note',copy.truncated));
      if(item.waiting){
        const note=el('div','in-cindy-running needs-user'),go=el('button','turn-resume',copy.handleInCindy);
        note.append(copy.waitingInCindy);
        go.type='button';go.onclick=()=>{go.disabled=true;send({type:'continue',chatId:chat.id});setTimeout(()=>{go.disabled=false;},3000);};
        note.append(go);p.append(note);
      }
      const meta=el('div','meta');if(item.text)meta.append(copyButton(item.text));
      if(item.inCindy&&!chat.appTask)meta.append(el('span','tag',copy.inCindy));
      if(item.stopped)meta.append(el('span','tag',copy.stopped));
      // A turn that ended partway keeps what it did; the user finishes it rather than asking again.
      if(item.failed==='TASK_PERMISSION_EXCEEDED'&&!work.length&&!item.text){
        const canLower=chat.settings?.full&&features.includes('webpage-chat-settings-v1');
        const error=el('div','turn-error',!last||canLower?U.error(item.failed,locale):copy.noDispatch);
        error.setAttribute('role','status');p.append(error);
        meta.append(el('span','tag failed',copy.notSent));
        if(last){
          const action=el('button','turn-resume',canLower?copy.retryAuto:copy.reviewRetry);
          action.type='button';action.disabled=!ready||chat.changing;
          action.onclick=()=>{
            if(canLower){
              if(send({type:'useAutoForRetry',chatId:chat.id}))action.disabled=true;
              else setStatus(copy.reconnecting,true);
            }else $('messages').querySelector('.turn.user .turn-action')?.click();
          };
          meta.append(action);
        }
      }else if(item.failed){
        meta.append(el('span','tag failed',copy.unfinished));
        const detail=last&&chat.notice?.error===item.failed?chat.notice.detail:null;
        const error=el('div','turn-error',item.failed==='TASK_TRANSLATION_ERROR'?
          copy.chatFailed+(detail?' '+detail:''):U.chatError(item.failed,locale));
        error.setAttribute('role','status');p.append(error);
        if(last){
          const hasResults=globalThis.CindyLearning.chatCanRecap(item.failed);
          const recap=item.requestId&&hasResults&&features.includes('webpage-chat-recap-v1');
          const inspect=!recap&&(hasResults||['TASK_OUTPUT_MISSING','CHAT_NO_REPLY','BAD_MODEL_OUTPUT','CHAT_RECAP_STALE'].includes(item.failed));
          const go=el('button','turn-resume',recap?copy.recap:inspect?copy.inCindyOpen:copy.resume);
          go.type='button';go.disabled=!ready;
          go.onclick=()=>{
            if(inspect){$('continue').click();return;}
            if(!guardModel())return;
            const model=routeFor(selection),modelName=(selection&&picker.resolveName(selection))||defaultModelName||'';
            const action=recap?{question:copy.recapAsk,recapFor:item.requestId}:{question:copy.resumeAsk,resume:true};
            if(!send({type:'ask',chatId:chat.id,...action,...(model?{route:model}:{}),modelName}))setStatus(copy.reconnecting,true);
          };
          meta.append(go);
        }
      }
      if(item.widen&&lastSite(item))meta.append(el('span','tag'+(item.widen==='declined'?' failed':''),(item.widen==='allowed'?copy.widenAllowed:copy.widenDeclined).replace('{{site}}',lastSite(item))));
      // The answer stopped at a site this chat may not use yet: the user decides, once, for this chat.
      if(last&&chat.widen)p.append(widenCard(chat.widen));
      if(item.transcript)meta.append(el('span','tag',copy.readTranscript));
      if(item.limited){const t=el('span','tag',item.limited==='ask'?copy.ranAsking:copy.ranReviewed);t.title=item.limited==='ask'?(item.unasked==='cindy'?copy.permissionRetryInCindy:item.unasked?copy.permissionUnasked:copy.permissionAsking):copy.permissionLimited;meta.append(t);}
      const info=el('span','meta-info');
      if(item.at){const t=el('span','time',relative(item.at));t.title=new Date(item.at).toLocaleString(locale);info.append(t);}
      const label=[item.model,item.source?.title||item.source?.url].filter(Boolean).join(' · ');if(label){const s=el('span','source',label);s.title=label;info.append(s);}
      if(info.childElementCount)meta.append(info);
      if(!item.running)p.append(meta);
      return p;
  }
  // Like the app's: scrolling down offers the way to the bottom for a moment. A new reply or something
  // waiting for the user keeps the button there while it is out of view.
  const jumpLabel=el('span','jump-label');
  let jumpAlert='',jumpDown=false,jumpTimer,jumpTop=0;
  function trackJump(){
    const list=$('messages'),delta=list.scrollTop-jumpTop;
    jumpTop=list.scrollTop;
    if(!stuck&&Math.abs(delta)<=1)return;
    clearTimeout(jumpTimer);
    jumpDown=!stuck&&delta>1;
    if(jumpDown)jumpTimer=setTimeout(()=>{jumpDown=false;paintToBottom();},2000);
  }
  function activeCard(){
    if(chat?.pending?.waiting)return streamNode?.querySelector('.waiting');
    if(chat?.approval)return $('messages').querySelector('.approval.card');
    const last=chat?.messages.at(-1);
    if(last?.waiting||askedInApp(last))return $('messages').querySelector('.in-cindy-running.needs-user,.question-link');
    return null;
  }
  function insideViewport(node){
    if(!node?.isConnected||$('messages').hidden)return false;
    const rect=node.getBoundingClientRect(),bounds=$('messages').getBoundingClientRect();
    return rect.height>0&&rect.top>=bounds.top-1&&rect.bottom<=bounds.bottom+1;
  }
  function paintToBottom(){
    const list=$('messages'),button=$('to-bottom');
    if(list.hidden){button.hidden=true;return;}
    const gap=list.scrollHeight-list.scrollTop-list.clientHeight;
    if(stuck&&gap<=globalThis.CindyStream.REPIN_AT_BOTTOM_PX)unreadReply=false;
    const card=activeCard(),target=card?.querySelector('.waiting-actions')||card;
    const offscreen=target&&!insideViewport(target)&&target.getBoundingClientRect().top>=list.getBoundingClientRect().bottom-2;
    const question=chat?.pending?.interaction?.kind==='question'||card?.classList.contains('question-link');
    const label=offscreen?(question?copy.jumpQuestion:copy.jumpApproval):unreadReply?copy.jumpReply:'';
    const shown=label||copy.toBottom;
    jumpAlert=label;
    if(jumpLabel.textContent!==shown){
      jumpLabel.textContent=shown;button.title=shown;button.setAttribute('aria-label',shown);
    }
    button.hidden=!label&&!jumpDown;
  }
  new ResizeObserver(()=>{
    const list=$('messages');
    if(list.hidden)return;
    resetPrevious();
    if(readingPosition.resume(shownFor))stuck=nearEnd(list);
    else if(followLayout(list)&&!list.querySelector('.empty'))list.scrollTop=list.scrollHeight;
    paintToBottom();
  }).observe($('messages'));
  $('to-bottom').append(icon('arrowDown',14),jumpLabel);
  $('to-bottom').onclick=()=>{
    const list=$('messages'),card=activeCard();
    resetPrevious();
    if(card&&jumpAlert&&jumpAlert!==copy.jumpReply){
      const focus=card.querySelector('.waiting-actions')||card;
      const top=list.scrollTop+focus.getBoundingClientRect().bottom-list.getBoundingClientRect().bottom+12;
      list.scrollTo({top,behavior:'instant'});
      card.tabIndex=-1;card.focus({preventScroll:true});paintToBottom();return;
    }
    list.scrollTo({top:list.scrollHeight,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
    paintToBottom();
  };
  globalThis.CindyReadingPosition.followIntent($('messages'),()=>stuck,follow=>{
    if(!readingPosition.pending)stuck=follow;
  },()=>{
    if(!$('messages').hidden&&!readingPosition.pending)readingPosition.schedule(shownFor);
    trackJump();paintToBottom();
  });
  let elapsedTimer=null,elapsedNode=null;
  const elapsed=p=>duration(Math.max(0,Date.now()-(p.started||Date.now())));
  const PICKUP_MS=600000,STALL_MS=6000,QUIET_MS=2000,SAME_START_MS=15000;
  const ACKED=['model','accepted','generating'];
  function liveTurn(){
    if(!chat||chat.pending)return chat?.pending||null;
    const message=chat.messages.findLast(item=>item.running&&!item.waiting);
    if(message)return {id:'c'+message.cindyId,message,stage:'model',started:message.started,text:message.text||'',timeline:timelineOf(message)};
    const last=chat.messages.at(-1);
    if(last?.role!=='user'||!last.appSent||last.appQueued||chat.notice?.error||Date.now()-last.at>=PICKUP_MS)return null;
    return {id:'s'+last.at,stage:'sent',started:last.at,text:'',timeline:[]};
  }
  function stageLabel(p,stalled){
    if(!stalled||ACKED.includes(p.stage))return copy.stageModel;
    if(p.stage==='sent')return copy.appSent;
    if(p.stage==='opening-task')return copy.stagePreparing;
    if(p.stage==='reconnecting')return copy.stageReconnecting;
    if(p.stage==='queued')return copy.stageQueued;
    if(p.stage==='submitting-task')return copy.stageSending;
    return attached()?copy.thinking:copy.stagePreparing;
  }
  const calm=matchMedia('(prefers-reduced-motion: reduce)');
  const GLIDE={duration:320,easing:'cubic-bezier(.16,1,.3,1)'};
  function glideRows(list,before,anchor,top){
    const asked=[...list.querySelectorAll(':scope > .turn.user')].at(-1);
    if(calm.matches||!anchor?.isConnected||!asked?.classList.contains('fresh')||before.includes(asked))return;
    const shift=top-anchor.getBoundingClientRect().top,bounds=list.getBoundingClientRect();
    if(shift<=1||shift>bounds.height)return;
    for(const row of before){
      const rect=row.isConnected&&row.getBoundingClientRect();
      if(rect&&rect.bottom+shift>bounds.top&&rect.top<bounds.bottom)row.animate([{transform:`translateY(${shift}px)`},{transform:'none'}],GLIDE);
    }
  }
  function foldAway(tail){
    if(calm.matches||!tail.isConnected){tail.remove();return;}
    const height=tail.offsetHeight,margin=getComputedStyle(tail).marginBottom;
    tail.className='tail-leaving';tail.setAttribute('aria-hidden','true');tail.inert=true;
    tail.animate([{height:height+'px',marginBottom:margin,opacity:1},{height:0,marginBottom:0,opacity:0}],{duration:200,easing:'cubic-bezier(.16,1,.3,1)'})
      .finished.catch(()=>{}).then(()=>tail.remove());
  }
  function keptBody(item,from){
    if(item.text.includes('cindy-ui'))return null;
    const view=from?.live&&progressViews.get(streamNode);
    if(view?.preview){
      view.handedOver=true;view.body.classList.remove('live-body');
      view.whole=item.text;
      view.reveal.holdFade();
      view.reveal.update(item.text);
      return view.body;
    }
    return from?.item?.text===item.text&&from.locale===locale?from.row.querySelector(':scope > .md'):null;
  }
  // Seconds or minutes, as the app says how long it worked.
  function duration(ms){
    return Q.formatSessionDuration(ms,locale==='zh-CN'?(_key,{days,hours,minutes})=>
      (days?days+' 天 ':'')+hours+' 小时 '+minutes+' 分':undefined);
  }
  // The tool calls behind an answer, like the app's work group: a summary line that opens into one
  // line per step. A group keeps the open state the user gave it while the chat repaints.
  const workOpen=new Map();
  // A run as the app shows a turn's work: a header that folds it, then in order what the agent said and
  // each step on a rail of dots (done, live, failed, not run). Older answers only have plain steps.
  const LOOKING=new Set(['page','tabs','shot','read','find','search','fetch','wait']);
  const looking=item=>LOOKING.has(item.kind)||(item.kind==='browse'&&item.detail==='status');
  const hasWorkDetails=items=>items.some(item=>item.type==='step'||item.type==='think');
  const timelineOf=item=>Array.isArray(item?.timeline)&&item.timeline.length?item.timeline:(Array.isArray(item?.steps)?item.steps:[]).map(s=>({type:'step',kind:s.kind,detail:s.detail,status:'done'}));
  function expandable(node,attribute='data-expanded'){
    node.tabIndex=0;
    node.setAttribute('role','button');
    node.setAttribute('aria-expanded','false');
    const toggle=e=>{
      e.stopPropagation();
      const open=node.getAttribute('aria-expanded')!=='true';
      node.setAttribute('aria-expanded',String(open));
      if(attribute==='class')node.classList.toggle('expanded',open);
      else node.toggleAttribute(attribute,open);
    };
    node.onclick=e=>{if(!window.getSelection()?.toString())toggle(e);};
    node.onkeydown=e=>{
      if(!e.repeat&&(e.key==='Enter'||e.key===' ')){e.preventDefault();toggle(e);}
    };
  }
  function workLabel(item,label){
    const text=el('span',label?'work-text':'work-detail',label||item.detail);
    if(item.kind!=='read'&&item.kind!=='edit')return text;
    const match=/(?:^|\s)([^\s/\\]+\.[a-zA-Z0-9]{1,12})(?::\d+(?:-\d+)?)?$/.exec(text.textContent);
    if(!match)return text;
    const name=match[0].trim(),file=el('span','work-file');
    file.append(icon('file',13),el('span',undefined,name));
    text.replaceChildren(text.textContent.slice(0,-name.length),file);
    return text;
  }
  const toolErrorCopy={INVALID_ARGS:'invalidToolInput',INVALID_PARAMS:'invalidToolInput',PERMISSION_DENIED:'toolDenied',TIMEOUT:'toolTimeout',TASK_BUSY:'toolBusy',REQUEST_CANCELLED:'toolCancelled',MODEL_UNAVAILABLE:'modelUnavailable'};
  function visibleStepError(item){
    const code=item.error;
    if(!code)return '';
    if(item.kind==='close'&&code==='USER_WINDOW')return copy.keptTab;
    if(Object.hasOwn(copy.stepErrors,code))return copy.stepErrors[code];
    if(Object.hasOwn(toolErrorCopy,code))return copy[toolErrorCopy[code]];
    const said=code.replace(/^[A-Z][A-Z0-9_]{2,}:\s*/,'');
    return locale==='zh-CN'&&!/[\u3400-\u9fff]/.test(said)?'':said;
  }
  const INLINE_STEP_ERRORS=new Set(['CONFIRMATION_REQUIRED','REVIEW_REQUIRED','STEP_HALTED','PAGE_OUT_OF_SCOPE','PAGE_LEASE_ENDED']);
  function workItem(item){
    if(item.type==='text'){const note=el('li','work-note');note.append(markdown(item.text));return note;}
    if(item.type==='more')return el('li','work-more',copy.moreSteps.replace('{{n}}',item.count));
    if(item.type==='think'){
      const row=el('li','work-step work-think');row.dataset.status='done';
      row.append(el('span','work-verb',item.ms>=1000?copy.thought.replace('{{duration}}',duration(item.ms)):copy.thoughtBrief));
      // The engine's own summary of its thinking, as the app shows it: two lines, click to expand in place.
      if(item.text){const said=el('div','work-think-text expandable',item.text);said.title=item.text;expandable(said,'class');row.append(said);}
      return row;
    }
    const row=el('li','work-step'),status=item.status||'done';row.dataset.status=status;row.dataset.kind=item.kind;
    if(item.empty===true&&status==='done')row.dataset.empty='1';
    const manage=item.kind==='tool'&&(item.detail==='manage_user_questions'||item.detail==='manage user questions'&&/\bcindy_helper\b/.test(item.label||''));
    const shownLabel=questionStep(item)?copy.asyncQuestion:manage?copy.manageQuestions:typeof item.label==='string'&&item.label.trim()?item.label.trim():'';
    row.title=shownLabel||item.detail||'';
    row.setAttribute('aria-label',shownLabel?[shownLabel,copy.stepStates[status]].filter(Boolean).join(' · '):[copy.verbs[item.kind]||copy.verbs.tool,item.detail,copy.stepStates[status]].filter(Boolean).join(' · '));
    const line=el('span','work-line');
    if(shownLabel){
      line.append(workLabel(item,shownLabel));
    }else{
      line.append(el('span','work-verb',copy.verbs[item.kind]||copy.verbs.tool));
      if(item.detail)line.append(workLabel(item,''));
    }
    if(item.times>1)line.append(el('span','work-times','×'+item.times));
    row.append(line);
    // The reason in a person's words: only shown when there is a specific explanation, matching the app's quiet failed step row.
    const hasError=status==='failed'||status==='skipped'&&item.error==='REVIEW_REQUIRED'||status==='unknown'&&item.error==='STEP_HALTED';
    const errorText=hasError?visibleStepError(item):'';
    if(errorText){
      const inlineError=INLINE_STEP_ERRORS.has(item.error);
      const reason=el('div','work-error'+(inlineError?'':' work-error-folded'),errorText);
      if(item.error&&!Object.hasOwn(copy.stepErrors,item.error)&&!Object.hasOwn(toolErrorCopy,item.error))reason.title=item.error;
      row.append(reason);
    }
    if(status==='waiting')row.append(el('div','work-held',copy.stepStates.waiting));
    // It may or may not have happened on the page: said plainly rather than shown as done.
    if(status==='unknown')row.append(el('div','work-unknown',copy.stepStates.unknown));
    if(shownLabel||item.detail||hasError){
      row.dataset.expandable='1';expandable(row);
      const info=[item.empty&&copy.noResults,Number.isFinite(item.ms)&&status!=='running'&&(item.ms<1000?item.ms+' ms':duration(item.ms))].filter(Boolean);
      if(info.length){
        row.append(el('div','work-info',info.join(' · ')));
        row.title=[row.title,...info].join(' · ');
      }
      const reason=row.querySelector('.work-error')?.textContent;
      if(info.length||reason)row.setAttribute('aria-description',[reason,...info].filter(Boolean).join(' · '));
    }
    return row;
  }
  // The same finished step repeated (a page read again, another wait) shows once with a count, as the app does.
  const sameStep=(a,b,tail)=>a?.type==='step'&&b?.type==='step'&&a.kind===b.kind&&a.detail===b.detail&&(a.label||'')===(b.label||'')&&!!a.empty===!!b.empty&&a.status===b.status&&
    (a.status==='done'||tail&&a.status==='running'&&a.kind==='page');
  function compact(items,tail){
    const out=[];
    for(const item of items){
      const last=out.at(-1);
      if(!sameStep(last,item,tail)){out.push({...item});continue;}
      last.times=(last.times||1)+1;
      if(Number.isFinite(last.ms)&&Number.isFinite(item.ms))last.ms+=item.ms;
      else delete last.ms;
    }
    return out;
  }
  const workSnapshots=new WeakMap();
  const sameWorkItem=(a,b)=>a?.type===b.type&&a.kind===b.kind&&a.detail===b.detail&&a.text===b.text&&a.label===b.label;
  function workList(items,tail=false,list=el('ol','work-steps')){
    const rows=compact(items,tail);
    if(tail&&rows.length){
      const offset=Array.from(list.children).findIndex(node=>sameWorkItem(workSnapshots.get(node),rows[0]));
      for(let i=0;i<offset;i++)list.firstElementChild.remove();
    }
    for(const [index,item] of rows.entries()){
      const old=list.children[index],before=workSnapshots.get(old);
      if(sameSnapshot(before,item))continue;
      const row=workItem(item);
      workSnapshots.set(row,item);
      if(!old){if(tail)row.classList.add('enter');list.append(row);continue;}
      const same=sameWorkItem(before,item);
      const target=same&&(row.matches('[aria-expanded]')?row:row.querySelector('[aria-expanded]'));
      const focused=old.contains(document.activeElement);
      if(target&&old.matches('[aria-expanded=true],:has([aria-expanded=true])')){
        target.setAttribute('aria-expanded','true');
        if(target===row)target.dataset.expanded='';
        else target.classList.add('expanded');
      }
      old.replaceWith(row);
      if(focused&&target)target.focus({preventScroll:true});
    }
    while(list.children.length>rows.length)list.lastElementChild.remove();
    return list;
  }
  function recordedWork(items,key){
    const list=el('ol','work-steps work-phases');
    const title=ms=>copy.worked.replace('{{duration}}',duration(ms));
    for(let i=0;i<items.length;){
      const item=items[i];
      if(item.beforeMs){
        const span=el('li','work-interval');
        span.append(el('span','work-glyph'),el('span','work-label',title(item.beforeMs)));
        list.append(span);
      }
      if(!item.phaseMs){
        const row=workItem(item);
        workSnapshots.set(row,item);
        list.append(row);i++;continue;
      }
      const start=i++,id=key+':'+start;
      while(i<items.length&&items[i].type!=='text'&&!items[i].phaseMs)i++;
      const entries=items.slice(start,i);
      const row=el('li','work-phase'),section=el('details'),toggle=el('summary'),arrow=el('span','work-chevron');
      row.dataset.start=String(start);
      row.dataset.end=String(i);
      arrow.append(icon('down',12));
      toggle.append(el('span','work-glyph'),el('span','work-label',title(item.phaseMs)),arrow);
      const ensure=()=>{if(!toggle.nextElementSibling)section.append(workList(entries));};
      toggle.onclick=()=>{
        workOpen.set(id,!section.open);
        if(!section.open)ensure();
      };
      section.append(toggle);
      section.open=workOpen.get(id)??entries.some(s=>s.status==='failed'||s.status==='waiting');
      if(section.open)ensure();
      section.ontoggle=()=>{
        if(section.open)ensure();
        if(!section.isConnected||readingPosition.pending)return;
        readingPosition.schedule(shownFor,true);paintToBottom();
      };
      row.append(section);list.append(row);
    }
    return list;
  }
  function workGroup(items,{key,label,live=false,time=null,history=false}){
    const box=el('details','work'+(live?' live':''));box.open=workOpen.has(key)?workOpen.get(key):false;
    const summary=el('summary'),chevron=el('span','work-chevron');chevron.append(icon('down',12));
    const showDetails=()=>{
      if(!box.querySelector(':scope > .work-body'))updateWorkItems(box,workSnapshots.get(box),true);
    };
    summary.addEventListener('click',event=>{
      if(summary.getAttribute('aria-disabled')==='true')return event.preventDefault();
      if(!box.open)showDetails();
      workOpen.set(key,!box.open);
    });
    box.addEventListener('toggle',()=>{
      if(box.open)showDetails();
      const list=$('messages');
      if(!box.isConnected||list.hidden||readingPosition.pending)return;
      stuck=nearEnd(list);
      readingPosition.schedule(shownFor,true);
      paintToBottom();
    });
    const title=el('span','work-label',[label,rhythm.exploration(items)].filter(Boolean).join(' · '));
    if(title.textContent!==label)title.title=title.textContent;
    summary.append(el('span','work-glyph'),title);
    if(time){
      const note=el('span','activity-note');
      note.hidden=true;
      time.setAttribute('aria-hidden','true');
      summary.append(note);
      summary.append(time);
    }
    summary.append(chevron);
    box.append(summary);
    box.dataset.workKey=key;
    updateWorkItems(box,items,box.open,history&&!box.open);
    return box;
  }
  const rhythm=globalThis.CindyWorkRhythm.create({el,words:()=>copy,locale:()=>locale,looking,reveal:revealPhase});
  function revealPhase(box,items,phase){
    workOpen.set(box.dataset.workKey,true);
    box.open=true;
    if(!box.querySelector(':scope > .work-body'))updateWorkItems(box,items);
    const target=phase.failed??phase.start;
    const group=[...box.querySelectorAll('.work-phase')].find(row=>Number(row.dataset.start)<=target&&target<Number(row.dataset.end));
    if(group&&!group.firstElementChild.open)group.querySelector('summary').click();
    const rows=group?group.querySelectorAll(':scope > details > .work-steps > li'):box.querySelectorAll(':scope > .work-body > .work-steps > li');
    let at=group?Number(group.dataset.start):0;
    for(const row of rows){
      if(row.classList.contains('work-interval'))continue;
      if(row.classList.contains('work-phase')){at=Number(row.dataset.end);continue;}
      const item=workSnapshots.get(row);
      at+=item?.times||1;
      if(at<=target)continue;
      if(phase.failed!=null&&row.hasAttribute('data-expandable')){
        row.dataset.expanded='';
        row.setAttribute('aria-expanded','true');
      }
      if(!row.hasAttribute('tabindex'))row.tabIndex=-1;
      row.focus({preventScroll:true});
      row.scrollIntoView({block:'nearest'});
      return;
    }
  }
  function updateWorkItems(box,items,draw=true,defer=false){
    workSnapshots.set(box,items);
    const summary=box.querySelector('summary');
    const hasSteps=hasWorkDetails(items);
    summary.tabIndex=hasSteps?0:-1;
    summary.setAttribute('aria-disabled',String(!hasSteps));
    summary.querySelector('.work-chevron').hidden=!hasSteps;
    rhythm.paint(box,items,defer);
    const body=box.querySelector(':scope > .work-body');
    if(!hasSteps||!draw)body?.remove();
    if(hasSteps&&draw){
      const overview=rhythm.overview(box,items);
      if(body){
        const focused=body.firstElementChild.contains(document.activeElement);
        body.firstElementChild.replaceWith(overview);
        workList(items,false,body.lastElementChild);
        if(focused)overview.querySelector('button')?.focus({preventScroll:true});
      }else{
        const content=el('div','work-body');
        content.append(overview,workList(items));
        box.append(content);
      }
      overview.hidden=!items.some(item=>item.type==='step'||item.type==='more')||
        items.filter(item=>item.type==='step').length===1&&!items.some(item=>item.status==='failed');
    }
  }
  // While the run goes on, its latest narration and the last few steps after it stay in view below the
  // folded group, as in the app; the text being written right now is shown as the answer, not here.
  // An engine that rarely narrates (Agy) still says what it is thinking about: its latest summary leads.
  function workTail(list,previous){
    const from=list.findLastIndex(item=>item.type==='text'||item.type==='think'&&item.text);
    const latest=from>=0?list[from]:null;
    const note=latest?.type==='text'?{type:'text',text:narration(list,from+1).text}:latest;
    const after=list.slice(from+1).filter(item=>item.type!=='text'&&!(item.type==='think'&&item.text)).slice(-3);
    if(!note&&!after.length)return null;
    const tail=previous||el('div','work-tail');
    const oldNote=tail.querySelector(':scope > .work-note'),steps=tail.querySelector(':scope > .work-steps');
    if(workSnapshots.get(tail)?.text!==note?.text||workSnapshots.get(tail)?.type!==note?.type){
      oldNote?.remove();
      workSnapshots.set(tail,note);
      if(note?.type==='think'){const n=el('div','work-note work-note-think expandable',note.text);n.title=note.text;expandable(n,'class');tail.prepend(n);}
      else if(note){const n=el('div','work-note');n.append(markdown(note.text));tail.prepend(n);}
    }
    if(!after.length)steps?.remove();
    else if(steps)workList(after,true,steps);
    else tail.append(workList(after,true));
    return tail;
  }
  // What the run waits for, answered here like the app's confirmation card. Deny and answers take
  // effect at once; Allow is confirmed once more in Cindy's own window, so a page cannot approve.
  function waitingCard(p,view){
    const it=p.interaction,box=el('div','waiting card');box.setAttribute('role','group');
    const busy=!!p.answering,done=p.answered===it.ref;
    const title=it.kind==='permission'?(copy.askTitle[it.action]||copy.askTitle.tool).replace('{{tool}}',it.tool||''):it.kind==='question'?copy.questionTitle:it.kind==='plan'?copy.planTitle:(it.title||copy.waitingUser);
    const head=el('div','waiting-head');head.append(icon('help',15),el('span','waiting-text',title));box.append(head);box.setAttribute('aria-label',title);
    if(it.kind==='permission'&&it.subject)box.append(el('div','waiting-subject',it.subject));
    if(it.kind==='permission'&&it.preview)box.append(el('pre','waiting-preview',it.preview));
    if(it.kind==='plan'){box.append(el('pre','waiting-preview',it.plan));if(it.truncated)box.append(el('div','waiting-subject',copy.planCut));}
    const actions=el('div','waiting-actions');
    const button=(label,cls,run)=>{const b=el('button',cls,label);b.type='button';b.disabled=busy||done;b.onclick=run;return b;};
    const answer=value=>{
      allowing=value.decision==='allow'?it.ref:null;
      const posted=send({type:'answer',chatId:chat.id,ref:it.ref,answer:value});
      if(!posted)setStatus(copy.reconnecting,true);
      return posted;
    };
    const openInCindy=()=>{setStatus(copy.opening);send({type:'continue',chatId:chat.id});};
    if(it.kind==='question'){
      globalThis.CindyQuestionCard.mount({view,it,box,actions,copy,el,icon,button,answer,locked:busy||done});
    }else if(it.kind==='permission'||it.kind==='plan'){
      // Like the app's confirmation card: Esc denies and Enter allows once, with the keys shown.
      const keyed=(b,act,key)=>{const label=b.textContent,k=el('kbd','waiting-kbd',key);k.setAttribute('aria-hidden','true');b.dataset.act=act;b.setAttribute('aria-label',label);b.setAttribute('aria-keyshortcuts',key==='Esc'?'Escape':key);b.replaceChildren(el('span','waiting-label',label),k);return b;};
      actions.append(keyed(button(copy.deny,'waiting-action',()=>answer({kind:it.kind,decision:'deny'})),'deny','Esc'));
      actions.append(it.allowHere?keyed(button(it.kind==='plan'?copy.allow:copy.allowOnce,'waiting-action primary',()=>answer({kind:it.kind,decision:'allow'})),'allow','Enter'):button(copy.allowInCindy,'waiting-action primary',openInCindy));
    }else actions.append(button(copy.handleInCindy,'waiting-action primary',openInCindy));
    if(busy||done)actions.append(el('span','waiting-state',done?copy.answeredNote:allowing===it.ref?copy.allowHint:copy.answeringNow));
    box.append(actions);return box;
  }
  // A page step the agent was refused (it has consequences): the user may let it take that one step.
  // Only a click allows it; Enter does not, so a stray key in the box never approves anything.
  function approvalCard(a){
    const box=el('div','waiting card approval');box.setAttribute('role','group');box.setAttribute('aria-label',copy.approveTitle);
    const head=el('div','waiting-head');head.append(icon('help',15),el('span','waiting-text',copy.approveTitle));box.append(head);
    // A control the page gives no name is described in the user's language, never in Cindy's own words.
    const named=copy.unnamed?.[a.label]??a.label,step=(copy.approveKinds[a.kind]||'')+(named?' “'+named+'”':'');
    box.append(el('div','waiting-subject',[step,a.site].filter(Boolean).join(' · ')),el('div','waiting-ask',copy.approveHint));
    const actions=el('div','waiting-actions');
    const decide=(decision,b)=>{if(decision==='allow'&&!guardModel())return;b.disabled=true;const model=routeFor(selection),modelName=(selection&&picker.resolveName(selection))||defaultModelName||'';send({type:'approval',chatId:chat.id,id:a.id,decision,question:copy.approvedAsk.replace('{{step}}',step.trim()),...(model?{route:model}:{}),modelName});};
    const deny=el('button','waiting-action',copy.approveDeny);deny.type='button';deny.dataset.act='deny';deny.onclick=()=>decide('deny',deny);
    {const k=el('kbd','waiting-kbd','Esc');k.setAttribute('aria-hidden','true');deny.setAttribute('aria-label',copy.approveDeny);deny.setAttribute('aria-keyshortcuts','Escape');deny.replaceChildren(el('span','waiting-label',copy.approveDeny),k);}
    // Allow waits a moment after the card appears, so a click meant for something else, as a newer
    // refusal replaces the card, does not land on it. Allowed while the answer still runs, the step is
    // taken as soon as the answer ends.
    const allow=el('button','waiting-action primary',a.allowed?copy.approveAllowed:copy.approveAllow);allow.type='button';allow.dataset.act='approve';allow.disabled=true;allow.onclick=()=>decide('allow',allow);
    if(!a.allowed)setTimeout(()=>{if(allow.isConnected)allow.disabled=!ready;},600);
    if(chat?.pending)box.append(el('div','waiting-subject',a.allowed?copy.approveQueued:copy.approveAfter));
    actions.append(deny,allow);box.append(actions);return box;
  }
  // The step that waits is the last one the agent started, when it is one that changes something.
  function waitingNote(steps){
    const box=el('div','waiting');box.setAttribute('role','status');
    const last=steps.at(-1),named=last&&['run','edit','fetch','browse','agent'].includes(last.kind)&&(last.label||last.detail);
    box.append(icon('help',15),el('span','waiting-text',named?copy.waitingStep.replace('{{step}}',last.label||((copy.verbs[last.kind]||'')+' '+last.detail)):copy.waitingUser));
    const b=el('button','waiting-action',copy.reviewInCindy);b.type='button';
    b.onclick=()=>{if(!chat)return;b.disabled=true;setStatus(copy.opening);send({type:'continue',chatId:chat.id});setTimeout(()=>{b.disabled=false;},3000);};
    box.append(b);return box;
  }
  function activityPhase(p,items){
    if(p.stopping||p.stage==='stopping')return 'stopping';
    if(p.waiting)return 'confirm';
    if(p.stage==='reconnecting'||p.stage==='queued')return 'stage';
    const running=items.findLast(item=>item.type==='step'&&item.status==='running');
    if(running){
      if(running.kind==='page')return 'reading';
      if(running.kind==='tabs')return 'checkingTabs';
      if(running.kind==='close')return 'closingTabs';
      if(running.kind==='search')return 'searching';
      if(running.kind==='open'||running.kind==='fetch')return 'openingPage';
      if(running.kind==='read'||running.kind==='find')return 'readingFiles';
      if(running.kind==='edit')return 'editing';
      if(running.kind==='run')return 'runningCmd';
      return 'working';
    }
    if(p.text)return 'writing';
    if(items.some(item=>item.type==='step'))return 'awaitingReply';
    return p.opened?'reading':'stage';
  }
  function paintActivity(view,p){
    const {work,items,answerAt,writing,cue}=view,now=Date.now();
    const label=work.querySelector('.work-label'),note=work.querySelector('.activity-note');
    const phase=activityPhase(p,items),acked=ACKED.includes(p.stage);
    view.handoffAt=acked||phase!=='stage'?null:view.handoffAt??now;
    const stalled=view.handoffAt!==null&&now-view.handoffAt>=STALL_MS;
    const hint=phase==='stage'?stageLabel(p,stalled):copy[phase];
    const answering=writing&&answerAt!=null&&!p.stopping&&!p.waiting;
    const active=phase==='stage'?items.length>0&&!stalled:
      !['stopping','confirm'].includes(phase)&&!(phase==='reading'&&p.opened);
    const text=answering?copy.worked.replace('{{duration}}',duration(Math.max(0,answerAt-view.started))):active?copy.working:hint;
    const state=answering?'answer':phase==='confirm'?'waiting':phase==='stage'&&!active?'thinking':phase;
    work.hidden=writing&&!p.waiting&&!p.stopping&&!hasWorkDetails(items);
    work.querySelector('.elapsed').hidden=answering;
    const detail=phase==='reading'&&p.opened?(p.opened===1?copy.openedOne:copy.openedPages.replace('{{n}}',p.opened)):'';
    if(work.dataset.state!==state)work.dataset.state=state;
    const exploration=active||answering?rhythm.exploration(items):'';
    const caption=exploration?text+' · '+exploration:text;
    if(label.textContent!==caption)label.textContent=caption;
    if(label.title!==hint)label.title=hint;
    if(note.textContent!==detail){note.textContent=detail;note.hidden=!detail;}
    const quiet=writing&&(answering||work.hidden)&&now-view.wroteAt>=QUIET_MS;
    if(cue.hidden===quiet)cue.hidden=!quiet;
  }
  const progressViews=new WeakMap();
  function progressView(p){
    const view=progressViews.get(streamNode);
    if(view)return view;
    const body=el('div','live-body'),time=el('span','elapsed',elapsed(p));
    body.dataset.selectionQuoteBody='';
    const work=workGroup([],{key:'p'+p.id,label:'',live:true,time}),cue=el('span','live-cue');
    cue.hidden=true;cue.setAttribute('aria-hidden','true');
    const options=markdownOptions(chat.id+':live:'+p.id);
    const reveal=globalThis.CindyStream.createReveal(body,(text,decorateStream)=>{
      if(!body.isConnected)return;
      const list=$('messages'),follow=followingTail(list);
      if(text)globalThis.CindyMarkdown.update(body,text===current.whole?text:globalThis.CindyStream.repairStreamingMarkdown(text),{...options,decorateStream});
      else{body.classList.remove('md','md-live');body.replaceChildren();}
      if(follow&&!list.hidden)list.scrollTop=list.scrollHeight;
      paintToBottom();
    });
    const current={work,time,body,cue,reveal,handoffAt:null,wroteAt:0,items:[],tail:null,card:null,waitKey:'',writing:false,preview:'',previewAt:null,answerAt:null};
    work.addEventListener('toggle',()=>refreshTail(current));
    streamNode.replaceChildren(work,body,cue);
    progressViews.set(streamNode,current);
    return current;
  }
  function refreshTail(view){
    const next=view.work.open||view.writing?null:workTail(view.items,view.tail);
    if(next===view.tail)return;
    if(view.tail&&!next&&view.writing)foldAway(view.tail);
    else view.tail?.remove();
    view.tail=next;
    if(next)view.work.after(next);
  }
  function paintWaiting(view,p){
    const answerable=!!(p.interaction&&features.includes('learning-answer-v1')&&features.includes('webpage-chat-answer-v1'));
    const key=p.waiting?JSON.stringify([answerable,p.interaction,p.answering,p.answered,answerable?null:view.items.findLast(item=>item.type==='step')]):'';
    if(view.waitKey===key)return;
    view.waitKey=key;
    view.card?.remove();view.card=null;
    if(!p.waiting||p.interaction?.kind!=='question')view.response=null;
    if(!p.waiting)return;
    const card=answerable?waitingCard(p,view):waitingNote(view.items.filter(item=>item.type==='step'));
    view.card=card;
    view.body.before(card);
    if(answerable&&p.interaction.kind==='question'&&stuck&&!questionNav.isOpen()){
      const active=document.activeElement,box=$('question'),idle=!active||active===document.body;
      if(focusedAsk!==p.interaction.ref?idle||(active===box&&!box.value):idle){focusedAsk=p.interaction.ref;card.tabIndex=-1;card.focus({preventScroll:true});}
    }
  }
  function projectSpeech(view,p,all){
    let text=p.text||'';
    const last=all.at(-1);
    if(!text&&!p.waiting&&!p.stopping&&p.stage==='model'&&view.preview&&sameSnapshot(view.timeline,all))text=view.preview;
    if(last?.type==='text'&&(text||!p.waiting&&!p.stopping)){
      const tail=narration(all,all.length,text);
      if(!text&&last.text.length>=599&&view.preview.startsWith(tail.text.slice(0,-2)))tail.text=view.preview;
      return {items:all.slice(0,tail.start),text:tail.text};
    }
    if(!text)return {items:all,text};
    if(last?.type==='step'){
      const previous=all.findLastIndex(item=>item.type==='text');
      if(previous>=0){
        const latest=all[previous].text.trim();
        if(latest===text.trim()||latest.length>=599&&text.trim().startsWith(latest.slice(0,598))||
          narration(all,previous+1).text===text.trim())return {items:all,text:''};
      }
    }
    return {items:all,text};
  }
  function paintStream(follow){
    const p=liveTurn();if(!streamNode||!p)return;const list=$('messages'),atEnd=follow??followingTail(list);
    const all=timelineOf(p),view=progressView(p),{work,time}=view;
    const {items:spoken,text}=projectSpeech(view,p,all);
    const count=text||p.waiting?0:globalThis.CindyLearning.workLeadSize(spoken);
    const lead=count?spoken.slice(0,count).map(item=>item.text).join('\n\n'):'';
    if(view.lead!==lead){
      view.lead=lead;view.leadNode?.remove();
      view.leadNode=lead?markdown(lead,chat.id+':lead:'+p.id):null;
      if(view.leadNode){
        view.leadNode.classList.add('work-lead');
        view.leadNode.dataset.selectionQuoteBody='';
        work.before(view.leadNode);
      }
    }
    const items=count?spoken.slice(count):spoken,changed=!sameSnapshot(view.items,items);
    const writing=!!text;
    if(view.preview!==text)view.wroteAt=Date.now();
    const started=chat.pending||!view.started||Math.abs(p.started-view.started)>SAME_START_MS?p.started:Math.min(view.started,p.started);
    const restarted=view.started!==started;
    view.started=started;
    if(!writing){
      view.previewAt=view.answerAt=null;
    }else if(!view.preview||!text.startsWith(view.preview)){
      view.previewAt=Date.now();view.answerAt=null;
    }else if(text.length>view.preview.length&&!items.some(item=>item.status==='running')){
      view.answerAt=view.previewAt;
    }
    view.preview=text;
    view.timeline=all;
    if(changed){
      view.items=items;
      updateWorkItems(work,items,work.open);
    }
    if(changed||writing!==view.writing){
      view.writing=writing;
      refreshTail(view);
    }
    paintActivity(view,p);
    paintWaiting(view,p);
    view.reveal.update(text);
    if(time!==elapsedNode||restarted){
      clearInterval(elapsedTimer);elapsedNode=time;
      const updateClock=()=>{
        if(time.hidden)return;
        const label=elapsed(view);
        if(time.textContent!==label)time.textContent=label;
      };
      updateClock();
      elapsedTimer=setInterval(()=>{
        if(!time.isConnected||progressViews.get(streamNode)!==view){clearInterval(elapsedTimer);return;}
        if(document.hidden||list.hidden)return;
        const turn=liveTurn();
        if(!turn){clearInterval(elapsedTimer);render();return;}
        const follow=followingTail(list);
        updateClock();paintActivity(view,turn);
        if(follow)list.scrollTop=list.scrollHeight;
      },500);
    }
    if(atEnd)list.scrollTop=list.scrollHeight;
    paintToBottom();
  }
  const connectionBar=el('div','connection-bar'),connectionTitle=el('span'),recheck=el('button','waiting-action');
  connectionBar.hidden=true;recheck.type='button';recheck.onclick=()=>retryConnection(recheck);
  connectionBar.append(connectionTitle,recheck);$('status').before(connectionBar);
  $('send').addEventListener('animationend',()=>$('send').classList.remove('settling'));
  function controls(){
    const busy=!!chat?.pending,text=$('question').value.trim(),full=busy&&(chat?.queue?.length||0)>=5;
    connectionBar.hidden=!connectError||!chat?.messages.length;
    if(!connectionBar.hidden){
      connectionTitle.textContent=copy.connectGuideTitle;
      if(!recheck.disabled)recheck.textContent=copy.recheckConnection;
    }
    const stoppable=busy&&!chat.appTask,settled=!$('stop').hidden&&!stoppable;
    $('stop').hidden=!stoppable;$('send').classList.toggle('settling',settled||$('send').classList.contains('settling')&&!stoppable);$('stop').disabled=!!chat?.pending?.stopping;$('send').hidden=stoppable&&!text;$('send').disabled=!chat||(!ready&&!canPrepareSend())||!text||full||!!delayedSend||!modelWarning.hidden;
    // While an answer is being written, the button says what Cindy's own setting will do with the next message.
    const steers=busy&&followUp==='steer'&&features.includes('webpage-chat-steer-v1')&&!chat.queue?.length,glyph=busy&&!steers?'clock':'up',hint=steers?copy.steerSend:busy?copy.queueSend:copy.send;
    if($('send').dataset.glyph!==glyph){$('send').dataset.glyph=glyph;$('send').replaceChildren(glyph==='clock'?icon('clock',15,2):icon('up',15,2.25));}
    $('send').classList.toggle('sending',!!delayedSend);
    if($('send').title!==hint){$('send').title=hint;$('send').setAttribute('aria-label',hint);}
    $('attach').disabled=!chat||!ready;
    $('new-chat').hidden=!chat?.messages.length&&!busy;$('continue').hidden=!chat?.canContinue;
    $('question').disabled=!chat;
  }

  // ---- Asking ----
  let submitAlternate=false;
  function ask({question,regenerate=false,keepDraft=false,alternateDelivery=false}={}){
    if(!chat||chat.changing||!ready||(chat.pending&&regenerate))return false;
    if(deferForModel(()=>ask({question,regenerate,keepDraft,alternateDelivery})))return false;
    const model=chat.appTask?null:routeFor(selection),modelName=chat.appTask?'':(selection&&picker.resolveName(selection))||defaultModelName||'';
    const chatId=chat.id,go=()=>{
      const posted=send({type:'ask',chatId,question,regenerate,keepDraft,...(!regenerate&&!keepDraft?{quoteAt:quotePlaces(true)}:{}),...(alternateDelivery?{alternateDelivery:true}:{}),...(model?{route:model}:{}),modelName});
      if(!posted){if(chatId===chat?.id)setStatus(copy.reconnecting,true);return false;}
      if(!regenerate){if(localNote?.chatId===chatId)localNote=null;quoteEdits=quoteEdits.filter(e=>e.chatId!==chatId);}
      return true;
    };
    // A picture still being prepared goes with this question, to the chat it was asked in. If the
    // picture cannot be made, the question is not sent without it: it comes back to the box.
    const job=imageJobs.get(chatId);
    const imageWork=job?.pending.some(p=>!p.removed)?job.work:null;
    if(regenerate)return go();
    if(!imageWork){
      if(localNote?.chatId===chatId&&localNote.imageFailed){note(copy.imageNotSent,true);return false;}
      return go();
    }
    const imageContext=()=>[chat?.id,tab?.id,tab?.url,chat?.detached,chat?.brief,chat?.settings,chat?.nextSettings,
      chat?.tabs?.map(t=>t.id),composerShots().map(s=>s.id),$('question').value];
    const intent={images:true,status:copy.waitingImages,context:imageContext()};
    delayedSend=intent;
    setStatus(intent.status);controls();
    if(!keepDraft)flushDraft();
    imageWork.then(ok=>{
      if(delayedSend!==intent)return;
      cancelDelayedSend();
      if(chat?.id!==chatId||document.hidden)return;
      if(!ok){note(copy.imageNotSent,true);return;}
      if(chat.changing||!ready||!sameSnapshot(intent.context,imageContext())||!sameSnapshot(model,routeFor(selection))){
        setStatus(copy.checkBeforeSend);return;
      }
      if(go()&&!keepDraft)clearSentComposer();
    });
    return keepDraft;
  }
  $('composer').addEventListener('submit',event=>{
    event.preventDefault();const question=$('question').value.trim();
    const alternateDelivery=submitAlternate;submitAlternate=false;
    if(!question||!chat||delayedSend||(!ready&&!canPrepareSend()))return;
    if(question.length>$('question').maxLength){setStatus(copy.questionTooLong,true);return;}
    // The queue is full: the question stays in the box rather than being dropped.
    if(chat.pending&&(chat.queue?.length||0)>=5){setStatus(copy.queueFull,true);return;}
    picker.close();menu.close();
    if(!ready||chat.changing){
      delayedSend={preparing:true,context:sendContext(),selection,status:copy.preparingChat};
      sayIfSlow(delayedSend);controls();return;
    }
    if(deferForModel(()=>{submitAlternate=alternateDelivery;$('composer').requestSubmit();}))return;
    if(ask({question,alternateDelivery}))clearSentComposer();
  });
  function clearSentComposer(){
    if(!chat.pending){readingPosition.cancel();stuck=true;$('messages').scrollTop=$('messages').scrollHeight;}
    clearTimeout(draftTimer);pendingDraft=null;
    $('question').value='';recall=-1;grow();controls();
  }
  // Where each quote sits in the words, as they are kept or, with trim, as they are sent.
  function quotePlaces(trim=false){
    const box=$('question'),text=box.value,lead=trim?text.length-text.trimStart().length:0,max=trim?text.trim().length:text.length;
    return box.quotes.map(q=>[q.id,Math.min(max,Math.max(0,q.at-lead))]);
  }
  let draftTimer=null,pendingDraft=null;
  function flushDraft(){
    clearTimeout(draftTimer);
    if(pendingDraft&&send(pendingDraft))pendingDraft=null;
  }
  function scheduleDraft(){
    if(!chat)return;
    clearTimeout(draftTimer);
    pendingDraft={type:'draft',chatId:chat.id,draft:$('question').value,quoteAt:quotePlaces(),at:Date.now()};
    draftTimer=setTimeout(flushDraft,250);
  }
  // Typing a question gets the agent ready in Cindy meanwhile, as the app does.
  let warmAsked={chatId:'',at:0},warmWhenReady=null;
  function warmUp(){
    warmWhenReady=null;
    if(!chat||chat.appTask||chat.pending||delayedSend||document.hidden||!$('question').value.trim()||$('question').value.trimStart().startsWith('/'))return;
    if(!ready||chat.changing||modelLoading()){
      if(!connectError&&(!chat.changing||chat.checkingSettings))warmWhenReady=chat.id;
      return;
    }
    const model=routeFor(selection);
    if(selection&&!model)return;
    const routeKey=JSON.stringify([model,chat.settings]);
    if(warmAsked.chatId===chat.id&&warmAsked.routeKey===routeKey&&Date.now()-warmAsked.at<5000)return;
    if(send({type:'warm',chatId:chat.id,...(model?{route:model}:{})}))warmAsked={chatId:chat.id,routeKey,at:Date.now()};
  }
  $('question').addEventListener('input',()=>{
    if($('question').value.trim())keepLive();
    cancelDelayedSend();grow();controls();
    if(chat?.inCindy&&!chat.pending)scheduleSync(false,true);
    if(menu.isOpen&&!slashOpen)menu.close();
    slashMenu();scheduleDraft();warmUp();
  });
  // Enter sends; while an answer is being written it queues the next question. Esc stops.
  $('question').addEventListener('keydown',event=>{
    if(event.isComposing||event.keyCode===229)return;
    if(menu.isOpen&&menu.key(event)){event.preventDefault();event.stopPropagation();return;}
    if(event.key==='Enter'&&!event.shiftKey){
      event.preventDefault();
      const isMac=/Mac/i.test(navigator.platform||'');
      submitAlternate=(isMac?event.metaKey:event.ctrlKey)&&!event.altKey;
      $('composer').requestSubmit();
    }
    // Backspace in an empty box takes off the last quote, as deleting a quote in the app's box does.
    else if(event.key==='Backspace'&&!event.metaKey&&!event.ctrlKey&&!event.altKey&&!event.shiftKey&&!$('question').value&&$('question').quotes.length){event.preventDefault();removeQuote($('question').quotes.at(-1).id);}
    // An empty box and the up arrow recall earlier questions, like the app; down walks back to the empty box.
    else if((event.key==='ArrowUp'||event.key==='ArrowDown')&&chat&&(recall>=0||!$('question').value)){
      const asked=chat.messages.filter(m=>m.role==='user').map(m=>m.text).reverse();
      if(event.key==='ArrowUp'&&recall+1>=asked.length||event.key==='ArrowDown'&&recall<0)return;
      event.preventDefault();recall+=event.key==='ArrowUp'?1:-1;recalling=true;
      const box=$('question');box.value=recall<0?'':asked[recall];grow();controls();box.setSelectionRange(box.value.length,box.value.length);recalling=false;
    }
  });
  $('question').addEventListener('input',()=>{if(!recalling)recall=-1;});
  // While a step waits for an OK, Enter allows once and Esc denies, as in the app's card; a question
  // takes its option numbers and Enter sends the answer. Typing, a focused control elsewhere and open
  // menus keep their keys, and Esc never stops a waiting run.
  document.addEventListener('keydown',event=>{
    if(event.isComposing||event.keyCode===229||questionNav.isOpen()||document.querySelector('dialog[open]'))return;
    if(event.key==='Escape'&&tipFor){event.preventDefault();event.stopPropagation();hideTip();return;}
    const digit=/^[1-9]$/.test(event.key);
    if((event.key!=='Enter'&&event.key!=='Escape'&&!digit)||event.repeat||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey)return;
    const card=document.querySelector('.assistant-live .waiting.card')||(event.key==='Escape'&&!chat?.pending?document.querySelector('.approval.card'):null);
    if(!card?.querySelector('[data-act]')||menu.isOpen||picker.isOpen||!$('history-view').hidden||!$('settings-view').hidden)return;
    const target=event.target instanceof Element?event.target:null,inCard=!!target&&card.contains(target);
    const required=card.querySelector('.waiting-actions')||card;
    if(!insideViewport(required)&&!(inCard&&card.classList.contains('question-card')&&insideViewport(target))){
      if(inCard||event.key==='Escape'){event.preventDefault();event.stopPropagation();}
      return;
    }
    const typing=!!target?.closest('input,select')||(!!target?.matches('textarea,.composer-input')&&target.value!=='');
    const control=!inCard&&!!target?.closest('button,a[href],summary,[role="button"],[role="option"],[role="menuitem"],[role="checkbox"],[role="radio"],[role="tab"]');
    if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation();
      const deny=card.querySelector('[data-act="deny"]');
      if(!typing&&!control&&deny&&!deny.disabled)deny.click();
      return;
    }
    if(digit){
      if(target?.closest('input,textarea,select,.composer-input')||control)return;
      const option=card.querySelector(`.waiting-option[data-num="${event.key}"]`);
      if(option&&!option.disabled){event.preventDefault();event.stopPropagation();option.click();}
      return;
    }
    // Enter on a picked option sends the answer, instead of pressing (and unpicking) that option again.
    const send=card.querySelector('[data-act="submit"]');
    if(target?.matches('.waiting-option[aria-checked=true]')&&send&&!send.disabled){event.preventDefault();event.stopPropagation();send.click();return;}
    if(typing||control||(inCard&&target.closest('button,input,textarea,select')))return;
    const allow=card.querySelector('[data-act="allow"],[data-act="submit"]');
    if(!allow||allow.disabled)return;
    event.preventDefault();event.stopPropagation();allow.click();
  },true);
  document.addEventListener('keydown',event=>{
    if(event.key!=='Escape'||event.isComposing||event.keyCode===229||event.defaultPrevented||event.repeat||
       picker.isOpen||translationPicker?.isOpen||questionNav.isOpen()||document.querySelector('dialog[open]'))return;
    if(menu.isOpen)menu.close();
    else if(delayedSend)cancelDelayedSend();
    else if(!$('history-view').hidden)hideHistory();
    else if(!$('settings-view').hidden)hideSettings();
    else if(editor)editor.cancel.click();
    else if(chat?.pending&&!chat.pending.waiting)stop();
    else return;
    event.preventDefault();
  });

  // ---- The list above the box: quick prompts ("/" or the + button) and tabs to add ----
  const menu=globalThis.CindyComposerMenu.create({host:$('menu'),anchor:$('attach'),input:$('question'),onClose:()=>{slashOpen=false;}});
  $('attach').append(icon('plus',17));
  let customPrompts=[];
  const promptStore=chrome.storage?.local;
  const savePrompts=()=>promptStore?.set({cindyPrompts:customPrompts}).catch(()=>{});
  function promptItems(filter=''){
    const q=filter.trim().toLowerCase(),match=(name,text)=>!q||name.toLowerCase().includes(q)||text.toLowerCase().includes(q);
    const use=text=>()=>{const box=$('question');box.value=text;menu.close();grow();controls();box.focus();box.setSelectionRange(text.length,text.length);box.dispatchEvent(new Event('input'));};
    const mine=customPrompts.filter(p=>match(p.name,p.text)).map(p=>({label:p.name,hint:p.text,icon:()=>icon('zap',14),run:use(p.text)}));
    const built=copy.builtins.filter(([name,text])=>match(name,text)).map(([name,text])=>({label:name,hint:text,icon:()=>icon('sparkle',14),run:use(text)}));
    return [...(mine.length?[{heading:copy.myPrompts},...mine]:[]),...(built.length?[{heading:mine.length?copy.builtinPrompts:copy.prompts},...built]:[])];
  }
  let slashOpen=false;
  function slashMenu(){
    const value=$('question').value;
    if(value.startsWith('/')&&!value.includes('\n')&&!/\s/.test(value)){slashOpen=true;menu.show({completeOnTab:true,items:promptItems(value.slice(1)),empty:copy.noPromptMatch});}
    else if(slashOpen){slashOpen=false;menu.close();}
  }
  async function tabsMenu(){
    const revision=menu.revision,chatId=chat?.id;
    const all=await chrome.tabs.query({windowId}).catch(()=>[]),picked=new Map((chat?.tabs||[]).map(t=>[t.id,t]));
    if(!menu.isOpen||revision!==menu.revision||!chatId||chatId!==chat?.id)return;
    const others=all.filter(t=>t.id!==tab?.id&&attachable(t));
    const multiple=others.length>1;
    const host=t=>{try{return new URL(t.url).hostname;}catch{return '';}};
    const toggle=t=>()=>{
      if(chatId!==chat?.id){menu.close();return;}
      if(picked.has(t.id))picked.delete(t.id);
      else if(picked.size<3)picked.set(t.id,tabInfo(t));
      else return;
      const tabs=Array.from(picked.values(),o=>({...tabInfo(o),favIconUrl:o.favIconUrl||o.favicon||''}));
      if(!send({type:'tabs',chatId,tabs})){menu.close();setStatus(copy.reconnecting,true);return;}
      if(!multiple){menu.close();$('question').focus();}
    };
    menu.show({title:multiple?copy.addTabs:copy.addTabs+' · '+copy.tabsLimit,empty:copy.noTabs,
      multiple:multiple?{done:copy.tabsDone,summary:()=>picked.size>=3?copy.tabsFull:copy.tabsCount.replace('{{n}}',picked.size)}:null,
      search:others.length>=6?{placeholder:copy.searchTabs,emptyText:copy.noMatchingTabs}:null,
      items:others.map(t=>({label:t.title||t.url,hint:host(t),filterable:true,searchText:[t.title,host(t)].join(' '),
      get checked(){return picked.has(t.id);},get disabled(){return picked.size>=3&&!picked.has(t.id);},
      icon:()=>{if(/^(https?:|data:image\/)/.test(t.favIconUrl||'')){const img=el('img','favicon');img.alt='';img.src=t.favIconUrl;return img;}return icon('window',14);},
      trailing:()=>{const mark=el('span','tab-check');mark.append(icon('check',13));return mark;},run:toggle(t)}))});
  }
  // ---- Pictures: pasted, dropped or picked, made into a JPEG small enough for one question ----
  const imageJobs=new Map(),imageWaiters=new Map();
  const MAX_IMAGES=globalThis.CindyLearning?.maxImages||3;
  async function imageFrom(file,thumbnail){
    if(!/^image\/(png|jpeg|webp|gif)$/.test(file?.type||'')||file.size>30*1024*1024)throw Error('IMAGE_UNSUPPORTED');
    const bitmap=await createImageBitmap(file),max=globalThis.CindyLearning?.imageMaxChars||380000;
    const encode=async(edge,quality)=>{
      const scale=Math.min(1,edge/Math.max(bitmap.width,bitmap.height)),w=Math.max(1,Math.round(bitmap.width*scale)),h=Math.max(1,Math.round(bitmap.height*scale));
      const canvas=new OffscreenCanvas(w,h),g=canvas.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,w,h);g.drawImage(bitmap,0,0,w,h);
      const bytes=new Uint8Array(await (await canvas.convertToBlob({type:'image/jpeg',quality})).arrayBuffer());
      let binary='';for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
      return btoa(binary);
    };
    try{
      let thumb='';
      for(const [edge,quality] of [[240,.6],[200,.5],[160,.45],[120,.4]]){thumb=await encode(edge,quality);if(thumb.length<=24000)break;}
      if(thumb.length>24000)throw Error('IMAGE_TOO_LARGE');
      if(!thumbnail(thumb))return null;
      for(const [edge,quality] of [[1600,.8],[1400,.7],[1100,.6],[900,.5],[700,.5]]){const base64=await encode(edge,quality);if(base64.length<=max)return {base64,thumb};}
    }finally{bitmap.close?.();}
    throw Error('IMAGE_TOO_LARGE');
  }
  // Pictures are made one after another; each goes to the chat it was added in, which the background
  // finds by id even when the panel has moved on. imageWork tells a waiting question whether it worked.
  const note=(text,error=false,imageFailed=false)=>{
    localNote={chatId:chat?.id,text,error,imageFailed};setStatus(text,error);
  };
  function transferImage(chatId,item,image){
    return new Promise(resolve=>{
      const done=ok=>{
        clearTimeout(timer);imageWaiters.delete(item.id);resolve(ok);
      };
      const timer=setTimeout(()=>done(false),15000);
      imageWaiters.set(item.id,{chatId,done});
      item.sent=send({type:item.kind==='upload'?'image':'capture',chatId,uploadId:item.id,after:item.after,...(image?{image}:{})});
      if(!item.sent)done(false);
    });
  }
  function addImages(files,capture=false){
    if(!files.length||!(capture?canScreenshot():canAddImage()))return;
    const chatId=chat.id,job=imageJobs.get(chatId)||{pending:[],work:null};
    const earlier=composerShots().map(s=>s.id);
    const room=Math.max(0,MAX_IMAGES-earlier.length),picked=files.slice(0,room);
    if(localNote?.chatId===chatId){localNote=null;setStatus('');}
    hideHistory();hideSettings();
    if(!picked.length){note(copy.imagesMax);$('question').focus();return;}
    cancelDelayedSend();
    const slots=picked.map(()=>{
      const slot={id:crypto.randomUUID(),kind:capture?'capture':'upload',removed:false,thumb:'',after:earlier.slice()};
      earlier.push(slot.id);
      return slot;
    });
    job.pending.push(...slots);
    const captured=capture?transferImage(chatId,slots[0]):null;
    const work=(job.work||Promise.resolve(true)).then(async previousOK=>{
      let ok=previousOK;
      for(const [index,file] of picked.entries()){
        const item=slots[index];
        try{
          if(item.removed)continue;
          if(captured){
            if(!await captured&&!item.removed)ok=false;
            continue;
          }
          const image=await imageFrom(file,thumb=>{
            if(item.removed)return false;
            item.thumb=thumb;
            if(chat?.id===chatId)paintContext();
            return true;
          });
          if(!item.removed&&image){
            const accepted=await transferImage(chatId,item,image);
            if(!accepted&&!item.removed)ok=false;
          }
        }catch{if(!item.removed)ok=false;}
        finally{
          job.pending=job.pending.filter(p=>p!==item);
          if(chat?.id===chatId)paintContext();
        }
      }
      if(chat?.id===chatId){
        if(!ok)note(capture?copy.shotFailed:copy.imageFailed,true,true);
        else if(files.length>picked.length)note(copy.imagesMax);
      }
      return ok;
    });
    job.work=work;imageJobs.set(chatId,job);
    paintContext();
    work.then(()=>{if(job.work===work)imageJobs.delete(chatId);});
    $('question').focus();
  }
  const imagePicker=el('input');imagePicker.type='file';imagePicker.accept='image/png,image/jpeg,image/webp,image/gif';imagePicker.multiple=true;imagePicker.hidden=true;document.body.append(imagePicker);
  imagePicker.onchange=()=>{addImages([...imagePicker.files]);imagePicker.value='';};
  const imageFiles=list=>[...(list||[])].filter(f=>f.type.startsWith('image/'));
  $('question').addEventListener('paste',event=>{
    const data=event.clipboardData,files=imageFiles(data?.files);
    // Copied text wins, unless the text is only the copied file's name (a file copied in Finder).
    const text=data?.getData('text/plain').trim()||'';
    if(!files.length||!canAddImage()||(text&&!files.some(f=>text===f.name||text.endsWith('/'+f.name))))return;
    event.preventDefault();addImages(files);
  });
  // Dropped files never open in the panel: pictures are added, anything else is refused.
  let dragDepth=0;
  const dragsFiles=event=>[...(event.dataTransfer?.types||[])].includes('Files');
  const dropping=on=>{document.body.classList.toggle('dropping',on);};
  document.addEventListener('dragenter',event=>{if(!dragsFiles(event))return;event.preventDefault();if(canAddImage()&&++dragDepth===1)dropping(true);});
  document.addEventListener('dragover',event=>{if(!dragsFiles(event))return;event.preventDefault();event.dataTransfer.dropEffect=canAddImage()?'copy':'none';});
  document.addEventListener('dragleave',event=>{if(!dragsFiles(event))return;if(dragDepth&&--dragDepth===0)dropping(false);});
  document.addEventListener('drop',event=>{
    if(!dragsFiles(event))return;event.preventDefault();dragDepth=0;dropping(false);
    if(!canAddImage())return;
    const files=imageFiles(event.dataTransfer.files);
    if(files.length)addImages(files);else note(copy.imageFailed,true);
  });
  $('attach').addEventListener('mousedown',e=>e.preventDefault());
  $('attach').onclick=()=>{
    if(menu.isOpen){menu.close();return;}
    if(!chat||!ready)return;slashOpen=false;
    const full=composerShots().length>=MAX_IMAGES;
    menu.show({items:[
      ...(canScreenshot()?[{label:copy.screenshot,hint:full?copy.imagesLimit:copy.screenshotHint,disabled:full,icon:()=>icon('camera',14),run:()=>{menu.close();addImages([null],true);}}]:[]),
      ...(canAddImage()?[{label:copy.addImage,hint:full?copy.imagesLimit:copy.addImageHint,disabled:full,icon:()=>icon('image',14),run:()=>{menu.close();imagePicker.click();}}]:[]),
      {label:copy.addTabs,hint:copy.addTabsHint,icon:()=>icon('window',14),run:()=>{tabsMenu();}},
      ...(attached()||chat.tabs?.length?[
        {label:chat.tabs?.length?(chat.brief?copy.useText:copy.allBrief):(chat.brief?copy.removeBrief:copy.pageBrief),hint:copy.briefHint,icon:()=>icon('list',14),run:()=>setBrief(!chat.brief)},
        {label:copy.preview,icon:()=>icon('eye',14),run:previewPages},
      ]:[]),
      {label:copy.prompts,hint:copy.promptsHint,icon:()=>icon('zap',14),run:()=>{menu.show({items:promptItems()});}},
    ]});
    $('question').focus();
  };
  var agentMode='auto';
  // A Cindy task may run in a mode this panel does not offer; it is kept until the user picks another.
  const ownPermission=()=>!!chat?.appPermission&&!['auto','bypassPermissions'].includes(chat.appPermission);
  function paintAct(){
    const b=$('act');if(!b)return;
    const full=agentMode==='full',own=ownPermission(),mode=own?copy.appPermission:full?copy.actFull:copy.actReview;
    b.hidden=false;
    b.replaceChildren(icon(full?'unlock':'sparkle',16));
    b.classList.toggle('auto',full);b.setAttribute('aria-label',copy.actLabel.replace('{{mode}}',mode));b.title=own?copy.appPermission:full?copy.actFullHint:copy.actReviewHint;
  }
  function paintAppTask(){
    const own=!!chat?.appTask,model=own&&!!chat.taskModel,permission=own&&!!chat.appPermission;
    let note=$('task-keeps');
    if(!note){note=el('span','task-keeps');note.id='task-keeps';$('model').before(note);}
    note.hidden=!own||model;note.textContent=note.hidden?'':copy.appKeeps;
    $('model').hidden=own&&!model;$('act').hidden=own&&!permission;
    $('model').disabled=own&&!!chat.changing;
    $('project').classList.toggle('locked',own);
    if(own){$('project').disabled=true;if(!project)$('project').hidden=true;}
  }
  function requestChange(change){
    if(!chat||chat.changing)return;
    cancelDelayedSend();
    if(!send({type:'changeSettings',chatId:chat.id,change,cancel:!change}))setStatus(copy.reconnecting,true);
  }
  function setAgentMode(next){
    requestChange({full:next==='full'});
  }
  function paintChange(){
    const pending=chat?.nextSettings,busy=!!chat?.changing,saving=busy&&!chat.checkingSettings;
    $('project').disabled=$('act').disabled=busy||!!pending;
    let bar=$('chat-change');
    if(!bar){bar=el('div','chat-change');bar.id='chat-change';bar.setAttribute('role','status');$('project-row').before(bar);}
    bar.replaceChildren();bar.hidden=!pending&&!saving;
    if(saving){bar.append(el('span',null,chat.confirmingMode?copy.confirmMode:copy.savingChat));return;}
    if(!pending)return;
    const label='full' in pending?(pending.full?copy.actFull:copy.actReview):pending.project?.label||copy.noProject;
    const cancel=el('button','change-cancel',copy.cancelChange);cancel.type='button';cancel.onclick=()=>requestChange(null);
    bar.append(el('span','change-label',copy.queuedChange+label),cancel);
  }
  chrome.storage?.local?.remove?.(['cindyAgentAuto','cindyAgentAutoSites'])?.catch?.(()=>{});
  paintAct();
  $('act').addEventListener('mousedown',e=>e.preventDefault());
  $('act').onclick=()=>{
    if(menu.isOpen){menu.close();return;}
    slashOpen=false;
    const full=agentMode==='full',auto=!full&&!ownPermission(),mark=checked=>()=>checked?icon('check',13):el('span');
    menu.show({active:full?1:0,trigger:$('act'),compact:true,items:[
      {label:copy.actReview,hint:copy.actReviewHint,icon:()=>icon('sparkle',17),checked:auto,trailing:mark(auto),run:()=>{menu.close();setAgentMode('auto');$('question').focus();}},
      {label:copy.actFull,hint:copy.actFullHint,icon:()=>icon('unlock',17),checked:full,trailing:mark(full),run:()=>{menu.close();setAgentMode('full');$('question').focus();}},
    ]});
    $('question').focus();
  };
  var project=null,projectList={state:'idle',items:[]};
  function paintProject(){
    const b=$('project');if(!b)return;
    const on=features.includes('webpage-chat-projects-v1');
    b.hidden=!on;
    const name=project?.label||copy.noProject;
    b.replaceChildren(icon(project?'folder':'chat',14),el('span','project-pill-name',name),icon('switchProject',13));
    b.classList.toggle('chosen',!!project);b.setAttribute('aria-label',copy.projectLabel.replace('{{name}}',name));b.title=project?name+'\n'+project.id:name;
  }
  function setProject(next){
    if((project?.id||'')!==(next?.id||''))requestChange({project:next?{id:next.id,label:next.label}:null});
  }
  let loadingProjects=null;
  function loadProjects(){
    return loadingProjects??=readProjects().finally(()=>{loadingProjects=null;});
  }
  async function readProjects(){
    if(projectList.state!=='ready')projectList={state:'loading',items:projectList.items};
    try{
      const r=await chrome.runtime.sendMessage({type:'cindy-learning',id:crypto.randomUUID(),request:{op:'models',context:JSON.stringify({projects:true})}});
      if(!r?.ok)throw Error(r?.error||'PROJECTS_UNAVAILABLE');
      const items=(Array.isArray(r.projects)?r.projects:[]).filter(p=>typeof p?.id==='string'&&typeof p.label==='string');
      projectList={state:'ready',items};
      if(project&&!items.some(p=>p.id===project.id))setStatus(U.error('PROJECT_UNAVAILABLE',locale),true);
    }catch(error){projectList={state:'failed',items:[],error:error?.message||'PROJECTS_UNAVAILABLE'};}
  }
  paintProject();
  $('project').addEventListener('mousedown',e=>e.preventDefault());
  $('project').onclick=async()=>{
    if(menu.isOpen){menu.close();return;}
    slashOpen=false;
    const mark=checked=>()=>checked?icon('check',13):el('span');
    const show=(keepQuery=false)=>{
      const items=[{heading:copy.chatOrProject},{label:copy.noProject,icon:()=>icon('chat',17),checked:!project,trailing:mark(!project),run:()=>{menu.close();setProject(null);$('question').focus();}},
        ...(projectList.items.length||projectList.state!=='ready'?[{heading:copy.projectsHeading}]:[]),
        ...projectList.items.map(p=>({label:p.label,title:p.id,filterable:true,searchText:p.label+' '+p.id,icon:()=>icon('folder',17),checked:project?.id===p.id,trailing:mark(project?.id===p.id),run:()=>{menu.close();setProject(p);$('question').focus();}}))];
      if(projectList.state==='loading')items.push({label:copy.projectsLoading,disabled:true});
      if(projectList.state==='failed')items.push({label:copy.projectsRetry,hint:U.error(projectList.error,locale),icon:()=>icon('refresh',14),run:()=>{menu.close();$('project').click();}});
      const active=Math.max(0,items.findIndex(item=>item.checked));
      const search=projectList.items.length>=5?{placeholder:copy.searchProjects,emptyText:copy.noProjectMatch}:null;
      menu.show({active,trigger:$('project'),compact:true,search,keepQuery,items});
      return !!search;
    };
    const loading=loadProjects();
    if(!show(false))$('question').focus();
    const revision=menu.revision;
    await loading;
    if(menu.isOpen&&menu.revision===revision)show(true);
  };
  function stop(){if(chat?.pending)send({type:'stop',chatId:chat.id});}
  $('stop').onclick=stop;
  $('new-chat').onclick=()=>{if(!tab)return;flushDraft();hideSettings();hideHistory();send({type:'new',tab:tabInfo(tab)});setStatus('');$('question').focus();};
  $('continue').onclick=()=>{if(!chat?.canContinue)return;$('continue').disabled=true;setStatus(copy.opening);send({type:'continue',chatId:chat.id});};

  // ---- History ----
  const relative=at=>{const diff=Date.now()-at;if(!at||diff<60000)return copy.justNow;const f=new Intl.RelativeTimeFormat(locale,{numeric:'auto'});
    for(const [unit,ms] of [['day',864e5],['hour',36e5],['minute',6e4]])if(diff>=ms)return f.format(-(unit==='day'?Math.round((new Date().setHours(0,0,0,0)-new Date(at).setHours(0,0,0,0))/ms):Math.floor(diff/ms)),unit);return copy.justNow;};
  // The head and search box stay while the list repaints, so typing is not interrupted by live updates.
  let historyItems=[],historyQuery='',historyScope='all';
  let appTasks={state:'idle',key:0,items:[],cursor:null,scope:'',error:''},appTasksTimer=null;
  const deletedTasks=new Set();
  const appTasksOn=()=>features.includes('app-tasks-v1');
  // Until Cindy has answered, its tasks are still to come: the list says so instead of passing for whole.
  const appTasksDue=()=>!appTasksOn()&&!configured;
  const appScope=()=>historyScope==='site'?null:JSON.stringify([historyScope,historyScope==='project'?project?.id||'':'']);
  function loadAppTasks(more=false){
    clearTimeout(appTasksTimer);
    const scope=appScope();
    if(!appTasksOn()||!scope||$('history-view').hidden)return;
    if(more&&(appTasks.state!=='ready'||!appTasks.cursor))return;
    const key=appTasks.key+1,cursor=more?appTasks.cursor:null;
    appTasks={state:'loading',key,scope,cursor,error:'',items:more||appTasks.scope===scope?appTasks.items:[],more};
    if(!send({type:'appTasks',key,scope:historyScope==='project'?'project':'recent',project:historyScope==='project'?project?.id||'':'',query:historyQuery,...(cursor?{cursor}:{})}))
      appTasks={...appTasks,state:'failed',error:'CINDY_DISCONNECTED'};
    paintHistory();
  }
  function receiveAppTasks(m){
    if(m.key!==appTasks.key)return;
    const {more}=appTasks;
    if(!m.ok)appTasks={...appTasks,state:'failed',error:m.error||'APP_HISTORY_UNAVAILABLE'};
    else{
      const items=new Map((more?appTasks.items:[]).map(item=>[item.id,item]));
      for(const item of m.items||[])items.set(item.id,item);
      appTasks={...appTasks,state:'ready',items:[...items.values()],cursor:m.cursor||null};
    }
    paintHistory();
  }
  function withAppTasks(own,q){
    const scope=appScope();
    if(!appTasksOn()||!scope||appTasks.scope!==scope)return own;
    const shown=new Set(historyItems.map(item=>item.task).filter(Boolean)),updated=new Map(appTasks.items.map(item=>[item.id,item.updated]));
    const known=own.map(item=>item.task&&updated.has(item.task)?{...item,updated:Math.max(item.updated,updated.get(item.task))}:item);
    const more=appTasks.items.filter(item=>!shown.has(item.id)&&!deletedTasks.has(item.id)&&(!q||appTasks.state!=='loading'||item.title.toLowerCase().includes(q)))
      .map(item=>({...item,app:true,chatTitle:item.title,site:item.projectName||copy.noProject}));
    return [...known,...more].sort((a,b)=>b.updated-a.updated);
  }
  function appTasksFooter(){
    const due=appTasksDue();
    if(!appTasksOn()&&!due||!appScope())return null;
    if(due?!connectError||configWaiters.length:appTasks.state==='loading')return el('p','history-more-state',copy.historyLoading);
    const failed=due||appTasks.state==='failed';
    if(!failed&&!appTasks.cursor)return null;
    const box=el('div','history-more'),button=el('button','waiting-action',failed?copy.historyRetry:copy.historyMore);
    button.type='button';button.onclick=()=>{if(due){void checkConnection();paintHistory();}else loadAppTasks(!failed);};
    if(failed){const said=el('span','history-more-error',U.error(due?connectError:appTasks.error,locale));said.setAttribute('role','status');box.append(said);}
    box.append(button);return box;
  }
  const currentHost=()=>{try{return pageable(tab)?new URL(tab.url).hostname.replace(/^www\./,''):'';}catch{return '';}};
  function paintHistory(items=historyItems){
    historyItems=items;
    const view=$('history-view');if(view.hidden)return;
    const site=currentHost(),withApp=appTasksOn()||appTasksDue();
    if(!site&&historyScope==='site')historyScope='all';
    let body=view.querySelector(':scope > .history-body');
    if(!body){
      view.replaceChildren();
      const head=el('div','settings-head'),back=iconButton('icon-button','back',copy.back,17);back.onclick=hideHistory;head.append(back,el('h2',undefined,copy.history));
      const search=el('input','history-search');search.type='search';search.placeholder=copy.searchChats;search.setAttribute('aria-label',copy.searchChats);search.value=historyQuery;
      search.oninput=()=>{historyQuery=search.value;paintHistory();if(appTasksOn()){clearTimeout(appTasksTimer);appTasksTimer=setTimeout(()=>loadAppTasks(),300);}};
      search.onkeydown=e=>{if(e.key==='Escape'&&!e.isComposing&&e.keyCode!==229&&search.value){e.preventDefault();e.stopPropagation();search.value='';historyQuery='';paintHistory();loadAppTasks();}};
      const scopeBar=el('div','history-scope');scopeBar.setAttribute('role','tablist');
      body=el('div','history-body');view.append(head,search,scopeBar,body);
      if(items.length||withApp)search.focus();else back.focus();
    }
    const scopeBar=view.querySelector(':scope > .history-scope');
    const kind=(withApp?'app':'own')+':'+locale;
    if(scopeBar.dataset.kind!==kind){
      scopeBar.dataset.kind=kind;scopeBar.replaceChildren();
      if(!withApp&&historyScope==='project')historyScope='all';
      for(const [val,label] of withApp?[['all',copy.historyRecent],['project',copy.historyProject],['site',copy.historyThisSite]]:[['all',copy.historyAll],['site',copy.historyThisSite]]){
        const b=el('button','history-scope-tab',label);b.type='button';b.dataset.scope=val;b.setAttribute('role','tab');
        b.onclick=()=>{if(historyScope===val)return;historyScope=val;paintHistory();loadAppTasks();};
        scopeBar.append(b);
      }
    }
    scopeBar.hidden=!withApp&&(!items.length||!site);
    for(const b of scopeBar.children){
      const on=b.dataset.scope===historyScope;
      b.classList.toggle('active',on);b.setAttribute('aria-selected',String(on));
      if(b.dataset.scope==='project'){b.textContent=project?copy.historyProject+' · '+project.label:copy.noProject;b.title=project?.id||'';}
      if(b.dataset.scope==='site'){b.hidden=!site;b.textContent=site&&!withApp?copy.historyThisSite+' · '+site:copy.historyThisSite;b.title=site;}
    }
    body.replaceChildren();
    paintUndo(view);
    if(!items.length&&!withApp){view.querySelector('.history-search').hidden=true;body.append(el('p','history-empty',copy.historyEmpty));return;}
    view.querySelector('.history-search').hidden=false;
    if(historyScope==='project')items=items.filter(item=>(item.project||'')===(project?.id||''));
    if(historyScope==='site'&&site)items=items.filter(item=>(item.site||'').toLowerCase()===site.toLowerCase());
    const q=historyQuery.trim().toLowerCase();
    const askedIn=item=>(Array.isArray(item.asked)&&item.asked.length?item.asked:[item.preview]).filter(v=>typeof v==='string'&&v);
    const matches=value=>typeof value==='string'&&value.toLowerCase().includes(q);
    const named=item=>(q&&[item.chatTitle,item.preview,...askedIn(item)].find(matches))||item.chatTitle||item.preview||askedIn(item)[0]||item.title;
    if(q)items=items.filter(item=>[item.title,item.chatTitle,item.preview,item.site,...askedIn(item)].some(matches));
    items=withAppTasks(items,q);
    const footer=appTasksFooter();
    if(!items.length){
      if(footer){body.append(footer);return;}
      body.append(el('p','history-empty',q?copy.noChatMatch:historyScope==='site'?copy.historyNoSiteMatch.replace('{{site}}',site):
        historyScope==='project'?copy.historyProjectEmpty.replace('{{project}}',()=>project?.label||copy.noProject):appTasksOn()?copy.historyEmpty:copy.noChatMatch));
      return;
    }
    const list=el('div','history-list');
    const startOfToday=new Date().setHours(0,0,0,0),dayOf=at=>at>=startOfToday?copy.today:at>=startOfToday-864e5?copy.yesterday:copy.earlier;
    let group='';
    for(const item of items){
      const day=dayOf(item.updated);if(day!==group){group=day;list.append(el('div','history-day',day));}
      const row=el('div','history-row'+(item.app?' from-app':'')+(item.id===chat?.id||item.app&&item.id===chat?.syncTask?' current':'')+(item.running?' running':''));
      const open=el('button','history-open');open.type='button';
      const meta=[item.count===0?copy.draftLabel:'',item.site,relative(item.updated)].filter(Boolean).join(' · ');
      open.title=item.title||'';
      const metaEl=el('span','history-meta');
      if(item.running){
        const badge=el('span','history-running-badge');badge.append(el('span','history-running-dot'),el('span',undefined,copy.answering));
        metaEl.append(badge);
        if(meta)metaEl.append(el('span','history-meta-text',meta));
      }else metaEl.textContent=meta;
      open.append(el('span','history-title',named(item)),metaEl);
      if(item.app){
        open.onclick=()=>{flushDraft();if(tab)send({type:'openApp',taskId:item.id,title:item.title,...(item.project?{project:{id:item.project,label:item.projectName}}:{}),tab:tabInfo(tab)});hideHistory();};
        row.append(open);list.append(row);continue;
      }
      open.onclick=()=>{flushDraft();if(tab)send({type:'open',chatId:item.id,tab:tabInfo(tab)});hideHistory();};
      const del=iconButton('icon-button history-delete','trash',copy.deleteChat,15);del.onclick=()=>{send({type:'delete',chatId:item.id});offerUndo(item);};
      row.append(open,del);list.append(row);
    }
    body.append(list);if(footer)body.append(footer);
  }
  // The chat just deleted can be brought back for a few seconds from the top of the list.
  // One live region above the list says what was deleted, so a repaint or a search does not re-announce it.
  let undoable=null,undoTimer=null;
  function paintUndo(view=$('history-view')){
    let bar=view.querySelector(':scope > .history-undo');
    if(!bar){
      bar=el('div','history-undo');bar.setAttribute('role','status');
      const back=el('button','history-undo-button',copy.undo);back.type='button';
      back.onclick=()=>{if(!undoable)return;const {id,task}=undoable;deletedTasks.delete(task);dropUndo();send({type:'undelete',chatId:id});view.querySelector('.history-search')?.focus();};
      bar.append(el('span','history-undo-text'),back);view.querySelector(':scope > .history-body')?.before(bar);
    }
    bar.hidden=!undoable;bar.querySelector('.history-undo-text').textContent=undoable?copy.deletedChat.replace('{{title}}',()=>undoable.title):'';
    return bar;
  }
  function dropUndo(){clearTimeout(undoTimer);if(!undoable)return;undoable=null;if(!$('history-view').hidden)paintUndo();}
  function offerUndo(item){
    clearTimeout(undoTimer);if(item.task)deletedTasks.add(item.task);undoable={id:item.id,task:item.task,title:Array.from(String(item.preview||item.title||'')).slice(0,40).join('')};
    undoTimer=setTimeout(dropUndo,8000);paintUndo().querySelector('.history-undo-button').focus();
  }
  function setPane(name,open){
    resetPrevious();
    if(open){cancelDelayedSend();readingPosition.save(shownFor);}
    $(name+'-view').hidden=!open;
    $(name).setAttribute('aria-pressed',String(open));
    $('messages').hidden=document.querySelector('footer').hidden=open;
    paintConversationBar();
    if(name==='history')send({type:'history',open});
    if(!open)$('question').focus({preventScroll:true});
    scheduleSync(!open);
  }
  function showHistory(){
    flushDraft();menu.close();picker.close();hideSettings();
    historyQuery='';historyScope='all';$('history-view').replaceChildren();setPane('history',true);loadAppTasks();
  }
  function hideHistory(){if(!$('history-view').hidden)setPane('history',false);}
  $('history').onclick=()=>$('history-view').hidden?showHistory():hideHistory();

  // ---- Tabs ----
  // The tab whose selection this panel follows; it stops reporting once the panel turns away or closes.
  let watchedTab=null;
  function unwatch(){
    if(watchedTab==null)return;
    chrome.tabs.sendMessage(watchedTab,{type:'cindy-page',action:'unwatch'}).catch(()=>{});
    watchedTab=null;
  }
  addEventListener('pagehide',()=>{readingPosition.save(shownFor);flushDraft();unwatch();});
  document.addEventListener('visibilitychange',()=>{
    scheduleSync(!document.hidden);
    if(document.hidden){pagePreview.close();readingPosition.save(shownFor);cancelDelayedSend();flushDraft();unwatch();reportUpdateIdle();return;}
    reportUpdateIdle();
    if(readingPosition.resume(shownFor)){stuck=nearEnd($('messages'));paintToBottom();}
    send({type:'bubble'});refresh(true).catch(()=>{});
  });
  // A panel Chrome opened for one tab shows that tab only, wherever the tab goes (another window included);
  // an older panel without its tab in the address follows the active tab of its window.
  async function currentTab(){
    if(ownTab==null)return (await chrome.tabs.query({active:true,windowId}))[0];
    const found=await chrome.tabs.get(ownTab).catch(()=>null);
    if(found&&found.windowId!==windowId)windowId=found.windowId;
    return found||undefined;
  }
  async function refresh(forcePageState=false,initialTab=undefined,watchRequested=false){
    if(!port)return;
    const generation=++lookup;const next=initialTab??await currentTab();if(generation!==lookup||!port)return;
    const changed=tab?.id!==next?.id||tab?.url!==next?.url,retitled=!changed&&(tab?.title!==next?.title||tab?.favIconUrl!==next?.favIconUrl);
    tab=next||null;
    if(changed){pagePreview.close();cancelDelayedSend();flushDraft();}
    if(watchRequested)needsWatch=false;
    else if(changed||retitled||needsWatch)watch();
    if(retitled&&!chat?.messages.length&&!chat?.pending)render();
    // Text already selected on the page when the panel turns to it is offered as the quote.
    if(changed&&(watchedTab!==tab?.id||!attachable(tab)))unwatch();
    if((changed||forcePageState)&&!document.hidden&&attachable(tab)){
      const asked=tab;watchedTab=asked.id;
      chrome.tabs.sendMessage(asked.id,{type:'cindy-page',action:'selection'}).then(r=>{
        if(watchedTab===asked.id&&tab?.url===asked.url&&typeof r?.text==='string')send({type:'selection',tabId:asked.id,text:r.text});
      }).catch(()=>{});
    }
    if(changed)menu.close();
    if(changed&&!$('settings-view').hidden)showSettings().catch(()=>{});
    paintContext();paintConversationBar();controls();
  }

  // ---- Model picker ----
  let selection=null,modelData={state:'idle',models:[],favorites:[],recents:[],preferences:'unsupported'},memory={},picker=null;
  let translationSel=null,translationPicker=null,defaultModelName='',followDefault=false,autoPicked=false;
  let preferredModel=null,taskSelection=false;
  const store=chrome.storage?.local;
  let modelsPromise=null;
  const modelLoading=()=>!followDefault&&features.includes('webpage-chat-models-v1')&&modelData.state!=='ready';
  const modelWarning=el('div','model-warning'),modelHint=el('span'),retryModels=el('button','waiting-action');
  modelWarning.id='model-warning';modelWarning.setAttribute('role','status');modelWarning.hidden=true;
  retryModels.type='button';
  retryModels.onclick=async()=>{
    retryModels.disabled=true;
    try{await loadModels();}finally{retryModels.disabled=false;}
    if(modelWarning.hidden)$('question').focus({preventScroll:true});
  };
  modelWarning.append(modelHint,retryModels);$('status').after(modelWarning);
  function unavailableModel(){
    return !!selection&&!followDefault&&!routeFor(selection)&&
      (!features.includes('webpage-chat-models-v1')||modelData.state==='ready'||modelData.state==='failed');
  }
  function paintModelWarning(){
    paintSession();
    const missing=ready&&!chat?.appTask&&unavailableModel();
    modelWarning.hidden=!missing;
    if(missing){
      modelHint.textContent=copy.missingRoute;
      retryModels.textContent=copy.checkModels;
    }
    if(!missing&&$('status').textContent===copy.modelNotReady)setStatus('');
    controls();
  }
  function guardModel(){
    if(chat?.appTask)return true;
    if(!unavailableModel()&&!modelLoading())return true;
    paintModelWarning();
    if(modelWarning.hidden)setStatus(copy.modelNotReady,true);
    return false;
  }
  function sayIfSlow(intent){
    setTimeout(()=>{if(delayedSend===intent){intent.slow=true;setStatus(intent.status);}},700);
  }
  function cancelDelayedSend(){
    if(!delayedSend)return;
    warmWhenReady=null;
    if($('status').textContent===delayedSend.status)setStatus('');
    delayedSend=null;
    controls();
  }
  function canPrepareSend(){
    return !!port&&!configured&&!connectError&&configWaiters.length>0;
  }
  function sendContext(){
    return [chat?.id,tab?.id,tab?.url,chat?.detached,chat?.brief,chat?.pending?.id,chat?.settings,chat?.nextSettings,$('question').value,
      boxQuotes(),chat?.shots?.map(shot=>shot.id),chat?.tabs?.map(t=>[t.id,t.url]),chat?.messages.at(-1)?.at];
  }
  function resumePreparedSend(){
    const intent=delayedSend;
    if(!intent?.preparing)return;
    if(!port||document.hidden||!chat||connectError||configured&&!ready||chat.notice?.error){cancelDelayedSend();return;}
    if(!sameSnapshot(sendContext(),intent.context)||intent.selection&&!sameSnapshot(intent.selection,selection)){
      cancelDelayedSend();setStatus(copy.checkBeforeSend);return;
    }
    if(!ready||chat.changing){if(intent.slow)setStatus(intent.status);return;}
    cancelDelayedSend();
    $('composer').requestSubmit();
  }
  function deferForModel(run){
    if(delayedSend)return true;
    if(chat?.appTask)return false;
    if(!modelLoading())return !guardModel();
    const intent={context:sendContext(),selection,status:copy.preparingModel};delayedSend=intent;
    sayIfSlow(intent);controls();
    loadModels().then(()=>{
      if(delayedSend!==intent)return;
      cancelDelayedSend();
      if(document.hidden||!sameSnapshot(sendContext(),intent.context)||!ready)return;
      if(!guardModel())return;
      if(intent.selection&&selection!==intent.selection&&!routeFor(intent.selection)){
        setStatus(copy.modelNotReady,true);return;
      }
      run();
    },()=>{if(delayedSend===intent){cancelDelayedSend();setStatus(copy.modelNotReady,true);}});
    return true;
  }
  function needsDevice(){
    const provider=selection?.providerId;
    return modelData.partial&&provider?.startsWith('remote~')&&provider!==modelData.requestedProvider&&!routeFor(selection);
  }
  function loadInitialModel(){
    if(ready&&chat&&!chat.checkingSettings&&features.includes('webpage-chat-models-v1')&&modelData.state==='idle'&&!modelsPromise)
      void loadModels(true);
  }
  function applyTaskModel(taskRoute,switched=false){
    const route=globalThis.CindyLearning.chatModelRoute(taskRoute);
    if(!route&&(!switched||!taskSelection))return;
    if(route)chat.taskModel=route;
    taskSelection=!!route;
    const next=route?{...configOfRoute(route),label:route.model}:preferredModel;
    followDefault=next==='follow';
    const cfg=followDefault?null:next;
    const sameChoice=route&&selection&&selection.agent===route.agentKind&&selection.modelId===route.model&&
      selection.providerId===route.providerId&&(selection.fast||false)===route.fastMode&&(selection.effort||'')===route.effort;
    if(sameChoice||route&&sameSnapshot(routeFor(selection),route)){autoPicked=false;return;}
    if(delayedSend){
      cancelDelayedSend();
      setStatus(copy.checkBeforeSend);
    }
    if(switched)warmWhenReady=null;
    setSelection(cfg,{remember:false});
    if(!selection&&modelData.state==='ready')pickLastUsed();
    if(ready&&!modelsPromise&&needsDevice())void loadModels(true);
  }
  async function loadModels(initial=false){
    if(modelsPromise)return modelsPromise;
    const source=port;
    const quick=initial||modelData.state==='idle';
    const initialProvider=quick?selection?.providerId:null;
    let partial=false;
    const run=(async()=>{
      if(!configured){
        try{await configure();if(port!==source)return;}
        catch(error){if(port!==source)return;modelData={...modelData,state:'failed',error:error?.message};picker?.refresh();translationPicker?.refresh();return;}
      }
      if(!features.includes('webpage-chat-models-v1')){modelData={...modelData,state:'ready'};picker?.refresh();translationPicker?.refresh();return;}
      if(modelData.state!=='ready'||needsDevice()){
        modelData={...modelData,state:'loading'};picker?.refresh();translationPicker?.refresh();
      }
      try{
        const request={op:'models',...(quick?{context:JSON.stringify(initialProvider?{initialProvider}:{localOnly:true})}:{})};
        const r=await chrome.runtime.sendMessage({type:'cindy-learning',id:crypto.randomUUID(),request});if(port!==source)return;if(!r?.ok)throw Error(r?.error);
        partial=quick&&r.partial===true;
        modelData={state:'ready',partial,requestedProvider:initialProvider,moreUnavailable:r.moreUnavailable===true,models:Array.isArray(r.models)?r.models:[],favorites:Array.isArray(r.favorites)?r.favorites:[],recents:Array.isArray(r.recents)?r.recents:[],preferences:r.preferences||'unsupported'};}
      // An older Cindy does not relay the model list yet: say so instead of showing an empty list.
      catch(error){
        if(port!==source)return;
        if(modelData.state!=='ready'||error?.message==='INVALID_OPERATION')modelData={...modelData,state:'failed',error:error?.message};
        else if(modelData.partial)modelData={...modelData,partial:false,moreUnavailable:true};
      }
      if(needsDevice()&&modelData.state==='ready')return;
      picker?.refresh();translationPicker?.refresh();
      if(!selection||autoPicked&&!$('question').value.trim()&&!delayedSend)pickLastUsed();
      if(modelData.state==='ready'){
        if(!delayedSend&&warmWhenReady===chat?.id&&document.activeElement===$('question'))warmUp();
      }
      if(!selection&&modelData.state==='ready'&&features.includes('translation-model-v1'))refreshDefaultModelName();
      if(selection?.favoriteUid&&modelData.preferences==='ok'&&!modelData.favorites.some(f=>f.uid===selection.favoriteUid)){const {favoriteUid,...rest}=selection;setSelection(rest);}
    })().finally(()=>{
      if(modelsPromise!==run)return;
      modelsPromise=null;
      if(port===source&&modelData.state==='ready'&&needsDevice())return loadModels(true);
      paintModelWarning();
      if(partial&&port===source&&(picker?.isOpen||translationPicker?.isOpen))void loadModels();
    });
    modelsPromise=run;return run;
  }
  // remember:false changes only this panel's choice; a pick by the user is saved ('follow' = the user picked Default).
  function setSelection(next,{remember=true}={}){
    const label=next&&(picker?.resolveName(next)||next.label);
    selection=next?{...next,...(label?{label}:{})}:null;autoPicked=false;
    if(remember){
      cancelDelayedSend();followDefault=!selection;
      preferredModel=selection||'follow';
      const route=routeFor(selection);
      if(route&&chat){
        taskSelection=false;
        chat.taskModel=route;
        send({type:'pickModel',chatId:chat.id,route});
      }
      if(followDefault&&features.includes('translation-model-v1'))refreshDefaultModelName();
      if(store)store.set({sidepanelModel:selection||'follow'}).catch(()=>{});
      warmUp();
    }
    picker?.paintTrigger();paintModelWarning();
  }
  // A pick in a Cindy task changes that task; the panel's own choice for its chats stays as it was.
  function pickTaskModel(cfg){
    const route=routeFor(cfg);
    if(!route||chat.changing)return;
    setSelection(cfg,{remember:false});
    chat.taskModel=route;taskSelection=true;
    send({type:'pickModel',chatId:chat.id,route});
  }
  // Like a new task in the app: without a pick of its own, the panel starts on the model you used last in Cindy.
  function pickLastUsed(){
    if(followDefault||(selection&&!autoPicked))return;
    const recent=(modelData.recents||[]).map(r=>({providerId:r.providerId,modelId:r.modelId,agent:r.agent,...(r.effort?{effort:r.effort}:{}),...(r.fast?{fast:r.fast}:{})})).find(c=>picker.resolveName(c));
    if(!recent)return;setSelection(recent,{remember:false});autoPicked=true;
  }
  // The exact route Cindy runs: the picked engine, effort (or the model's recommended one) and Fast.
  function routeFor(cfg){
    const m=cfg&&modelData.models.find(m=>m.route.providerId===cfg.providerId&&m.route.model===cfg.modelId&&m.route.agentKind===cfg.agent);
    return m?{agentKind:cfg.agent,providerId:cfg.providerId,model:cfg.modelId,effort:cfg.effort||m.defaultEffort||m.route.effort||'',fastMode:cfg.fast||false}:null;
  }
  const favorite=async mutation=>{const r=await chrome.runtime.sendMessage({type:'cindy-learning',id:crypto.randomUUID(),request:{op:'model-favorite',mutation}});if(!r?.ok)throw Error(r?.error||'FAVORITE_FAILED');modelData={...modelData,favorites:r.favorites||[]};};
  const memoryStore={get:k=>memory[k],set:(k,v)=>{memory[k]=v;store?.set({sidepanelModelMemory:memory}).catch(()=>{});},delete:k=>{delete memory[k];store?.set({sidepanelModelMemory:memory}).catch(()=>{});}};
  const configureModels=()=>{chrome.tabs.create({url:'cindy://settings/providers'}).catch(()=>{});};
  async function subscriptions(subscriptionEngine){
    const source=port;
    const r=await chrome.runtime.sendMessage({type:'cindy-learning',id:crypto.randomUUID(),
      request:{op:'models',context:JSON.stringify({subscriptionEngine})}});
    return source===port&&r?.ok&&Array.isArray(r.providers)?r.providers:[];
  }
  picker=globalThis.CindyModelPicker.create({
    trigger:$('model'),locale:()=>locale,data:()=>modelData,selected:()=>selection,
    select:cfg=>chat?.appTask?pickTaskModel(cfg):setSelection(cfg),favorite,memory:memoryStore,configure:configureModels,subscriptions,
    status:{defaultLabel:()=>defaultModelName||copy.defaultModel,reload:()=>loadModels(),error:text=>setStatus(text,true),done:()=>$('question').focus()},
  });
  // The app refreshes its catalog every time the picker opens; so does the side panel.
  $('model').addEventListener('click',()=>{if(picker.isOpen&&modelData.state!=='loading')loadModels();});

  // ---- Settings: the same preferences the page panel used, so pages pick them up as before ----
  $('settings').append(icon('gear',16));
  const L=globalThis.CindyLearning;
  async function readPrefs(){try{return (await chrome.storage.local.get('cindyReadingPreferences')).cindyReadingPreferences||{};}catch{return {};}}
  // One read-merge-write at a time, so two quick changes cannot overwrite each other.
  let saving=Promise.resolve();
  function savePrefs(changes){const run=saving.then(()=>writePrefs(changes));saving=run.catch(()=>{});return run;}
  async function writePrefs(changes){const stored=await readPrefs();const merged={...stored,...changes};
    if(changes.autoSites){const sites={...(stored.autoSites&&typeof stored.autoSites==='object'?stored.autoSites:{})};for(const [o,v] of Object.entries(changes.autoSites)){if(v===undefined)delete sites[o];else sites[o]=v;}merged.autoSites=sites;}
    await chrome.storage.local.set({cindyReadingPreferences:merged});}
  function toggleRow(label,hint,checked,onChange){const row=el('label','setting-row'),text=el('span','setting-text');text.append(el('span',undefined,label));if(hint)text.append(el('small',undefined,hint));
    const input=el('input','switch');input.type='checkbox';input.setAttribute('role','switch');input.checked=checked;input.onchange=()=>onChange(input.checked).catch(()=>{input.checked=!input.checked;});row.append(text,input);return row;}
  function paintUpdate(){
    const status=$('extension-update');
    if(!status)return;
    status.hidden=!pendingUpdate;
    const label=pendingUpdate?.manual?copy.updateManual:copy.updateReady;
    status.textContent=pendingUpdate?label.replace('{{version}}',pendingUpdate.version):'';
  }
  let settingsGen=0;
  async function showSettings(){
    flushDraft();menu.close();picker.close();hideHistory();
    // Local reads only, then one synchronous build; a newer open supersedes an older one.
    const gen=++settingsGen,tabAccess={permissions:['tabGroups']},prefs=await readPrefs();
    const granted=chrome.permissions?await chrome.permissions.contains(tabAccess).catch(()=>false):false;
    if(gen!==settingsGen)return;
    const view=$('settings-view');view.replaceChildren();
    const head=el('div','settings-head'),back=iconButton('icon-button','back',copy.back,17);back.onclick=hideSettings;head.append(back,el('h2',undefined,copy.settings));
    const manifest=chrome.runtime.getManifest?.();
    if(manifest?.version){
      const version=el('span','extension-version','Cindy · v'+manifest.version);
      version.title=manifest.name;head.append(version);
    }
    const status=el('p','extension-update');status.id='extension-update';status.setAttribute('role','status');
    view.append(head,status);paintUpdate();
    // Same rule pages use to pick the language: saved setting, then the plugin's older saved target,
    // then Chinese. Showing anything else would not match what Translate actually produces. The
    // older target comes from Cindy, so only this select waits for it; the rest opens at once.
    const langRow=el('label','setting-row'),select=el('select','setting-select');langRow.append(el('span','setting-text',copy.target),select);
    const fill=target=>{select.replaceChildren();for(const code of new Set([target,...L.commonLanguages])){const o=el('option',undefined,L.languageName(code));o.value=code;o.selected=code===target;select.append(o);}};
    select.onchange=()=>savePrefs({webTarget:select.value}).catch(()=>{});
    if(L.validTarget(prefs.webTarget))fill(prefs.webTarget);
    else{fill('zh-CN');select.disabled=true;
      chrome.runtime.sendMessage({type:'cindy-learning',id:crypto.randomUUID(),request:{op:'preferences'}}).catch(()=>null)
        .then(r=>{if(gen!==settingsGen||!select.isConnected)return;if(r?.ok&&L.validTarget(r.target))fill(r.target);select.disabled=false;});}
    // Bilingual or translation only; open pages switch what is already translated without new model calls.
    const modeRow=el('div','setting-row'),seg=el('div','segmented');seg.setAttribute('role','radiogroup');seg.setAttribute('aria-label',copy.webMode);modeRow.append(el('span','setting-text',copy.webMode),seg);
    for(const [value,label] of [['both',copy.bilingual],['translation',copy.translationOnly]]){const b=el('button',undefined,label);b.type='button';b.setAttribute('role','radio');b.setAttribute('aria-checked',String((prefs.webMode==='translation'?'translation':'both')===value));
      b.onclick=()=>{for(const x of seg.children)x.setAttribute('aria-checked',String(x===b));savePrefs({webMode:value}).catch(()=>{});};seg.append(b);}
    const group=el('div','setting-group');group.append(langRow,modeRow);
    let origin='';try{origin=pageable(tab)?new URL(tab.url).origin:'';}catch{}
    if(origin)group.append(toggleRow(copy.autoSite,copy.autoSiteHint.replace('{{site}}',new URL(origin).hostname),prefs.autoSites?.[origin]===true,v=>savePrefs({autoSites:{[origin]:v?true:undefined}})));
    const group2=el('div','setting-group');
    group2.append(toggleRow(copy.selectionButton,'',prefs.selectionButton===true,v=>savePrefs({selectionButton:v})),toggleRow(copy.autoVideo,'',prefs.autoVideo!==false,v=>savePrefs({autoVideo:v})));
    const group3=el('div','setting-group');
    const placement=el('label','setting-row tab-placement'),mode=el('select','setting-select'),summary=el('span','setting-text'),hint=el('small');
    mode.id='panel-tab-mode';mode.setAttribute('aria-label',copy.panelTabs);
    for(const [value,name] of [['group',copy.tabGroup],['background',copy.tabBehind],['window',copy.tabSeparate]]){
      const option=el('option',undefined,name);option.value=value;mode.append(option);
    }
    mode.value=['background','window'].includes(prefs.panelTabMode)?prefs.panelTabMode:'group';
    summary.append(el('span',undefined,copy.panelTabs),hint);placement.append(summary,mode);group3.append(placement);
    const controls=toggleRow(copy.tabGroups,copy.tabGroupsHint,granted,async enabled=>{
      const ok=enabled?await chrome.permissions.request(tabAccess):await chrome.permissions.remove(tabAccess);
      if(!ok){controls.querySelector('small').textContent=copy.groupDenied;throw Error('PERMISSION');}
      if(!enabled)chrome.storage.local.set({[groupHintKey]:'dismissed'}).catch(()=>{});
      paintPlacement();
    });
    controls.querySelector('input').id='panel-tab-style';
    const art=el('div','setting-art');
    if(chrome.permissions)group3.append(controls,art);
    const windowRow=el('label','setting-row tab-placement'),windowMode=el('select','setting-select'),windowText=el('span','setting-text'),windowHint=el('small');
    const onMac=/Mac/.test(navigator.platform),dockName=onMac?copy.dockMac:copy.dockOther,savedWindowMode=()=>prefs.agentWindowMode==='desk'||prefs.agentWindowMode==='dock'?prefs.agentWindowMode:onMac?'desk':'dock';
    windowMode.id='agent-window-mode';windowMode.setAttribute('aria-label',copy.agentWindow);
    for(const [value,name] of [['dock',copy.agentWindowDock.replace('{{dock}}',dockName)],['desk',copy.agentWindowDesk]]){
      const option=el('option',undefined,name);option.value=value;windowMode.append(option);
    }
    windowMode.value=savedWindowMode();
    const paintWindowMode=()=>{windowHint.textContent=windowMode.value==='desk'?copy.agentWindowDeskHint:onMac?copy.agentWindowDockHintMac:copy.agentWindowDockHint;};
    windowText.append(el('span',undefined,copy.agentWindow),windowHint);windowRow.append(windowText,windowMode);group3.append(windowRow);
    windowMode.onchange=async()=>{
      const value=windowMode.value;windowMode.disabled=true;
      try{await savePrefs({agentWindowMode:value});prefs.agentWindowMode=value;}
      catch{windowMode.value=savedWindowMode();}
      finally{windowMode.disabled=false;paintWindowMode();}
    };
    paintWindowMode();
    function paintPlacement(){
      const inGroup=mode.value==='group';
      hint.textContent=inGroup?copy.tabHereHint:mode.value==='window'?copy.tabSeparateHint:copy.tabBehindHint;
      controls.hidden=mode.value==='background';
      controls.querySelector('.setting-text span').textContent=inGroup?copy.tabGroups:copy.tabWindowGroups;
      controls.querySelector('small').textContent=inGroup?copy.tabGroupsHint:copy.tabWindowHint;
      art.hidden=!inGroup||!controls.querySelector('input').checked;
      if(!art.hidden&&!art.firstChild)art.append(globalThis.CindyTabGroupArt(locale==='zh-CN'||locale==='zh-TW',{compact:true}));
    }
    mode.onchange=async()=>{
      const value=mode.value;mode.disabled=true;
      try{await savePrefs({panelTabMode:value});prefs.panelTabMode=value;}
      catch{mode.value=prefs.panelTabMode||'group';}
      finally{mode.disabled=false;paintPlacement();}
    };
    paintPlacement();
    // Translation and subtitles use the plugin's model setting; it is picked right here with the same picker.
    if(features.includes('translation-model-v1'))group2.append(translationModelRow());
    else{
      const model=el('button','setting-row link');model.type='button';const mt=el('span','setting-text');mt.append(el('span',undefined,copy.translationModel),el('small',undefined,copy.translationModelHint));
      const go=el('span','setting-action');go.append(el('span',undefined,copy.changeInCindy),icon('external',14));model.append(mt,go);
      model.onclick=()=>chrome.tabs.create({url:'cindy://plugins/my-browser'}).catch(()=>{});group2.append(model);
    }
    const section=(title,...nodes)=>{view.append(el('h3','setting-section-title',title),...nodes);};
    section(copy.sectionAppearance,bubbleSettings());
    section(copy.sectionReading,group,group2);
    if(group3.childElementCount)section(copy.sectionTabs,group3);
    section(copy.sectionPrompts,promptSettings());
    setPane('settings',true);back.focus({preventScroll:true});
  }
  function bubbleSettings(){
    const core=globalThis.CindyRichCore,group=el('div','setting-group'),row=el('div','setting-row bubble-row'),swatches=el('div','bubble-swatches');
    row.style.cursor='default';row.append(el('span','setting-text',copy.bubbleColor),swatches);group.append(row);
    swatches.setAttribute('role','radiogroup');swatches.setAttribute('aria-label',copy.bubbleColor);
    const mark=()=>{for(const b of swatches.querySelectorAll('[role=radio]'))b.setAttribute('aria-checked',String(b.dataset.value===ownBubble||(b.dataset.value==='custom'&&ownBubble.startsWith('#'))));};
    const pick=value=>{setBubble(value);mark();};
    const option=(value,label,color)=>{const b=el('button','bubble-swatch'+(value==='follow'?' follow':''),value==='follow'?label:'');b.type='button';b.dataset.value=value;b.setAttribute('role','radio');b.setAttribute('aria-label',label);b.title=label;if(color)b.style.background=color;else if(value==='default')b.classList.add('plain');b.onclick=()=>pick(value);swatches.append(b);};
    option('follow',copy.bubbleFollow);
    for(const preset of core.USER_BUBBLE_PRESETS)option(preset,copy.bubbleNames[preset],core.userBubbleSeed(preset));
    const custom=el('label','bubble-swatch custom'),input=el('input');custom.dataset.value='custom';custom.setAttribute('role','radio');custom.title=copy.bubbleCustom;input.type='color';input.setAttribute('aria-label',copy.bubbleCustom);input.value=ownBubble.startsWith('#')?ownBubble:'#6699cc';input.oninput=()=>pick(input.value);custom.append(input);swatches.append(custom);
    mark();
    const fontRow=el('div','setting-row font-size-row'),stepper=el('div','font-stepper');
    fontRow.style.cursor='default';
    const dec=el('button','font-step','−'),val=el('button','font-value'),inc=el('button','font-step','+');
    dec.type=val.type=inc.type='button';
    dec.setAttribute('aria-label',copy.fontSizeSmaller);dec.title=copy.fontSizeSmaller;
    inc.setAttribute('aria-label',copy.fontSizeLarger);inc.title=copy.fontSizeLarger;
    const paintStep=()=>{
      val.textContent=ownFontSize+'px';
      val.title=ownFontSize===FONT_DEFAULT?'':copy.fontSizeReset;
      val.disabled=ownFontSize===FONT_DEFAULT;
      dec.disabled=ownFontSize<=FONT_MIN;
      inc.disabled=ownFontSize>=FONT_MAX;
    };
    dec.onclick=()=>{setFontSize(ownFontSize-1);paintStep();};
    inc.onclick=()=>{setFontSize(ownFontSize+1);paintStep();};
    val.onclick=()=>{setFontSize(FONT_DEFAULT);paintStep();};
    paintStep();
    stepper.append(dec,val,inc);
    fontRow.append(el('span','setting-text',copy.fontSize),stepper);
    group.append(fontRow);
    return group;
  }
  // Quick prompts of the user's own, used from the "/" list. Kept in this browser.
  function promptSettings(){
    const group=el('div','setting-group'),head=el('div','setting-row'),text=el('span','setting-text');
    text.append(el('span',undefined,copy.promptsSetting),el('small',undefined,copy.promptsSettingHint));head.append(text);head.style.cursor='default';
    const list=el('div','prompt-list'),form=el('form','prompt-form'),name=el('input'),body=el('textarea');
    const actions=el('div','prompt-form-actions'),cancel=el('button','prompt-cancel',copy.cancelEdit),add=el('button',undefined,copy.addPrompt);
    name.placeholder=copy.promptName;name.maxLength=40;name.setAttribute('aria-label',copy.promptName);
    body.placeholder=copy.promptText;body.maxLength=2000;body.setAttribute('aria-label',copy.promptText);
    cancel.type='button';cancel.hidden=true;add.type='submit';add.disabled=true;
    let editingId=null;
    const stopEdit=()=>{editingId=null;name.value='';body.value='';add.textContent=copy.addPrompt;cancel.hidden=true;check();paint();};
    cancel.onclick=stopEdit;
    const paint=()=>{list.replaceChildren();for(const p of customPrompts){
      const row=el('div','prompt-row'+(editingId===p.id?' editing':'')),t=el('span','setting-text');t.append(el('span',undefined,p.name),el('small',undefined,p.text));
      const editBtn=iconButton('icon-button','pen',copy.editPrompt,14);editBtn.onclick=()=>{editingId=p.id;name.value=p.name;body.value=p.text;add.textContent=copy.savePrompt;cancel.hidden=false;check();paint();name.focus();};
      const del=iconButton('icon-button','trash',copy.deletePrompt,15);del.onclick=()=>{if(editingId===p.id)stopEdit();customPrompts=customPrompts.filter(x=>x!==p);savePrompts();check();paint();};
      row.append(t,editBtn,del);list.append(row);}};
    const check=()=>{add.disabled=!name.value.trim()||!body.value.trim()||(!editingId&&customPrompts.length>=30);};
    name.oninput=body.oninput=check;
    form.onsubmit=event=>{event.preventDefault();if(add.disabled)return;
      if(editingId){customPrompts=customPrompts.map(x=>x.id===editingId?{...x,name:name.value.trim(),text:body.value.trim()}:x);savePrompts();stopEdit();return;}
      customPrompts=[...customPrompts,{id:crypto.randomUUID(),name:name.value.trim(),text:body.value.trim()}];savePrompts();name.value='';body.value='';check();paint();};
    actions.append(cancel,add);form.append(name,body,actions);paint();group.append(head,list,form);return group;
  }
  const configOfRoute=r=>r&&{providerId:r.providerId,modelId:r.model,agent:r.agentKind,...(r.effort?{effort:r.effort}:{}),...(r.fastMode?{fast:r.fastMode}:{})};
  async function translationModelRequest(extra={}){
    const r=await chrome.runtime.sendMessage({type:'cindy-learning',id:crypto.randomUUID(),request:{op:'models',context:JSON.stringify({translationModel:extra})}});
    if(!r?.ok)throw Error(r?.error||'MODEL_UNAVAILABLE');return r;
  }
  // Without a pick, questions use the plugin's model setting: show its name instead of a bare "Default".
  async function refreshDefaultModelName(){
    try{const r=await translationModelRequest();const cfg=configOfRoute(r.route);defaultModelName=cfg?(picker.resolveName(cfg)||r.route.model):'';}
    catch{defaultModelName='';}
    picker.paintTrigger();paintSession();
  }
  function translationModelRow(){
    const row=el('div','setting-row'),text=el('span','setting-text'),hint=el('small',undefined,copy.translationModelHint);
    text.append(el('span',undefined,copy.translationModel),hint);
    const trigger=el('button','model-trigger setting-model');trigger.type='button';trigger.title=copy.chooseModel;
    row.append(text,trigger);
    translationPicker?.close();
    translationPicker=globalThis.CindyModelPicker.create({
      trigger,locale:()=>locale,data:()=>modelData,selected:()=>translationSel,
      select:async cfg=>{
        const previous=translationSel;translationSel=cfg?{...cfg,label:translationPicker.resolveName(cfg)||cfg.label}:null;translationPicker.paintTrigger();
        try{
          if(cfg){const route=routeFor(cfg);if(!route)throw Error('ROUTE_UNAVAILABLE');await translationModelRequest({route});}
          else await translationModelRequest({clear:true});
          hint.textContent=copy.translationSaved;hint.classList.remove('error');refreshDefaultModelName();
        }catch(error){translationSel=previous;translationPicker.paintTrigger();hint.textContent=U.error(error.message,locale);hint.classList.add('error');}
      },
      favorite,memory:memoryStore,configure:configureModels,subscriptions,
      status:{defaultLabel:()=>copy.translationDefault,reload:()=>loadModels(),error:text=>{hint.textContent=text;hint.classList.add('error');},done:()=>{}},
    });
    translationPicker.refresh();
    trigger.addEventListener('click',()=>{if(translationPicker.isOpen&&modelData.state!=='loading')loadModels();});
    translationModelRequest().then(r=>{
      const cfg=configOfRoute(r.route);
      translationSel=cfg?{...cfg,label:translationPicker.resolveName(cfg)||r.route.model}:null;translationPicker.paintTrigger();
      if(modelData.state!=='ready')loadModels().then(()=>{if(translationSel){translationSel={...translationSel,label:translationPicker.resolveName(translationSel)||translationSel.label};translationPicker.paintTrigger();}});
    }).catch(error=>{hint.textContent=U.error(error.message,locale);hint.classList.add('error');});
    translationPicker.paintTrigger();
    return row;
  }
  function hideSettings(){
    settingsGen++;
    if($('settings-view').hidden)return;
    translationPicker?.close();setPane('settings',false);
  }
  $('settings').onclick=()=>$('settings-view').hidden?showSettings():hideSettings();
  // The page panel's settings button opens the side panel here.
  chrome.runtime.onMessage?.addListener(m=>{if(m?.type==='cindy-sidepanel-view'&&m.view==='settings'){chrome.storage.session?.remove('sidepanelView').catch(()=>{});showSettings();}});
  chrome.tabs.onActivated.addListener(info=>{if(ownTab==null&&info.windowId===windowId)refresh().catch(()=>{});});
  chrome.tabs.onAttached?.addListener(id=>{if(id===ownTab)refresh().catch(()=>{});});
  chrome.tabs.onUpdated.addListener((id,change)=>{if(id!==tab?.id)return;if(change.url||change.title||change.favIconUrl||change.status==='complete')refresh(change.status==='complete').catch(()=>{});});
  const [[initialTab,saved]]=await Promise.all([globalThis.CindyPanelStart.ready,readingPosition.ready]);
  windowId=initialTab?.windowId??(await chrome.windows.getCurrent()).id;
  const initialModel=saved?.sidepanelModel;
  preferredModel=initialModel==='follow'||initialModel&&typeof initialModel==='object'&&typeof initialModel.modelId==='string'?initialModel:null;
  if(initialModel==='follow')followDefault=true;
  else if(initialModel&&typeof initialModel==='object'&&typeof initialModel.modelId==='string')selection=initialModel;
  if(saved?.sidepanelModelMemory&&typeof saved.sidepanelModelMemory==='object')memory=saved.sidepanelModelMemory;
  if(typeof saved?.cindyUserBubble==='string')ownBubble=saved.cindyUserBubble;
  if(saved?.cindyFontSize!==undefined)ownFontSize=parseFontSize(saved.cindyFontSize);
  customPrompts=(Array.isArray(saved?.cindyPrompts)?saved.cindyPrompts:[]).filter(p=>p&&typeof p.name==='string'&&typeof p.text==='string').slice(0,30);
  const lang=saved?.cindyMenuLocale||chrome.i18n?.getUILanguage?.()||navigator.language;
  locale=/^zh/i.test(lang)?'zh-CN':'en';
  const started=connect(globalThis.CindyPanelStart);
  const initialPage=globalThis.CindyPanelStart.moved?undefined:initialTab;
  delete globalThis.CindyPanelStart;
  labels();paintBubble();paintFontSize();
  const connected=checkConnection(started);
  await refresh(false,initialPage,started&&!!initialPage);
  // Like the app's selection quote: once the mouse is let go on text picked in the chat, "Add to chat"
  // shows where it let go, above or below the text, never over the box. It goes with the selection,
  // and on any scroll or resize.
  const quoteBar=el('div','selection-quote'),addButton=el('button','selection-quote-add');addButton.type='button';quoteBar.hidden=true;quoteBar.append(addButton);document.body.append(quoteBar);
  const quoteBounds=()=>({top:Math.max(8,$('messages').getBoundingClientRect().top),bottom:document.querySelector('footer').getBoundingClientRect().top});
  function readPicked(){
    const sel=document.getSelection(),list=$('messages');
    if(!chat||!ready||list.hidden||!sel||sel.isCollapsed||!sel.rangeCount)return null;
    const range=sel.getRangeAt(0);if(!list.contains(range.startContainer)||!list.contains(range.endContainer))return null;
    const raw=Q.readQuoteText(sel,range);if(!raw.trim())return null;
    const anchor=Q.getFloatingAnchor(sel,range,quoteBounds());
    return anchor&&{text:Q.trimQuoteNewlines(raw),...anchor,listTop:list.scrollTop,listLeft:list.scrollLeft};
  }
  function hidePicked(){picked=null;quoteBar.hidden=true;}
  function showPicked(next){
    picked=next;if(!next){quoteBar.hidden=true;return;}
    addButton.replaceChildren(icon('messageSquarePlus',14),el('span',undefined,copy.addToChat));quoteBar.hidden=false;
    const bounds=quoteBounds(),pos=Q.getFloatingPosition(next,quoteBar.offsetWidth,innerWidth,bounds);
    // The end of a pick scrolled out of the chat's view still keeps the button inside it.
    const height=quoteBar.offsetHeight,lowest=next.placement==='above'?bounds.bottom-8:bounds.bottom-8-height;
    quoteBar.style.left=pos.left+'px';quoteBar.style.top=Math.max(bounds.top,Math.min(pos.top,lowest))+'px';quoteBar.style.transform=pos.transform;
  }
  // Read once the events of this release are done, so a click that clears the selection comes first.
  document.addEventListener('mouseup',()=>setTimeout(()=>showPicked(readPicked()),0));
  document.addEventListener('selectionchange',()=>{const sel=document.getSelection();if(picked&&(!sel||sel.isCollapsed))hidePicked();});
  document.addEventListener('scroll',({target})=>{
    if(picked&&(target!==$('messages')||target.scrollTop!==picked.listTop||target.scrollLeft!==picked.listLeft))hidePicked();
    if(tipFor&&target.contains(tipFor)&&tipFor.getBoundingClientRect().top!==tipAnchorTop)hideTip();
  },true);
  addEventListener('resize',()=>{if(picked)hidePicked();if(!tip.hidden)hideTip();});
  quoteBar.addEventListener('mousedown',event=>event.preventDefault());
  addButton.onclick=()=>{if(!picked)return;const text=Q.limitQuoteText(picked.text);document.getSelection()?.removeAllRanges();hidePicked();addQuote(text);};
  chrome.commands?.getAll?.().then(list=>{const keys=(Array.isArray(list)&&list.find(c=>c?.name==='toggle-cindy'||c?.name==='open-cindy')?.shortcut)||'';if(keys!==openShortcut){openShortcut=keys;if(!chat?.messages.length&&!chat?.pending)render();}}).catch(()=>{});
  await connected;
  // Opened from the page panel's settings button: go straight to settings, in the right language.
  try{const r=await chrome.storage.session?.get('sidepanelView');if(r?.sidepanelView==='settings'){chrome.storage.session.remove('sidepanelView').catch(()=>{});showSettings();}}catch{}
})();
