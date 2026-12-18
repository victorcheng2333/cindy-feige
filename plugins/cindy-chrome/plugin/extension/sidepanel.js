'use strict';
// The side panel only shows chats: they run in the extension's background (chat-service.js), so a
// question keeps going when the panel closes or another tab comes forward. Page text is read only
// after Send, never on tab selection or panel open.
(async()=>{
  const $=id=>document.getElementById(id),U=globalThis.CindyUI;
  // Lucide outlines, the icon set of the Cindy app.
  const paths={
    pen:['M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7','M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z'],
    languages:['m5 8 6 6','m4 14 6-6 2-3','M2 5h12','M7 2h1','m22 22-5-10-5 10','M14 18h6'],
    globe:['M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20','M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20','M2 12h20'],
    up:['m5 12 7-7 7 7','M12 19V5'],down:['m6 9 6 6 6-6'],check:['M20 6 9 17l-5-5'],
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
    privacy:'Page text is sent to your AI when you send.',partial:'Only part of this page was read.',tabMoved:'An added tab has moved to another page, so it was left out.',screenshot:'Screenshot this page',screenshotHint:'Send what you see on the page with your question',removeShot:'Remove screenshot',shotLabel:'Page screenshot',shotFailed:'Could not take a screenshot of this page. Make sure it is showing in the current window.',shotDropped:'The screenshot was left out: it shows another page, or this Cindy cannot take pictures yet.',withShot:'With a screenshot',addToChat:'Add to chat',pageQuote:'Selected on the page. It goes when you clear the selection.',quotesMax:'A question takes up to 8 quotes.',quotesCut:'The quotes were long, so some were shortened when sent.',shortcutHint:'Press {{keys}} anytime to open or close Cindy.',addImage:'Add image',addImageHint:'Send a picture from your computer with your question',imageLabel:'Image',removeImage:'Remove image',withImage:'With an image',imageFailed:'This picture could not be added. Use a PNG, JPEG, WebP or GIF image.',imagesMax:'Up to 3 pictures per question: the rest were left out.',imagesLimit:'Up to 3 pictures per question',imagesOne:'Only the first picture went with this question: update Cindy to send several at once.',imageDropped:'The picture was left out: update Cindy Chrome in Cindy to send pictures.',dropImage:'Drop to add the picture',queueFull:'Up to 5 questions can wait. Send this one after an answer finishes.',noText:'This page has no readable text; Cindy looks at the page itself.',upgrade:'Update Cindy Chrome in Cindy to use webpage chat.',stopped:'Stopped',stopping:'Stopping…',permissionLimited:'Cindy ran this answer with auto-review: the plugin\'s AI settings in Cindy do not allow full access.',ranReviewed:'Ran with auto-review',ranAsking:'Ran asking you step by step',permissionAsking:'Cindy ran this answer with its default permission, asking you before steps with consequences: the plugin\'s AI settings in Cindy do not allow the chosen one, or you did not allow it there.',permissionUnasked:'Cindy could not ask you for the chosen permission this time (another request may be open, or Cindy was busy), so this answer ran with its default permission, asking you before steps with consequences. Your next question tries again.',permissionRetryInCindy:'An earlier request for the chosen permission did not finish, so this answer ran with Cindy\'s default permission, asking you before steps with consequences. Open this chat in Cindy to ask for it again there.',stageReconnecting:'Picking the answer up again…',stopUnconfirmed:'Stopped waiting, but Cindy did not confirm the stop: the step under way may still have taken effect. Check the page.',unfinished:'Not finished',resume:'Finish the rest',resumeAsk:'Finish what is left of my last request.',widenTitle:'To go on, Cindy needs to work on {{site}}.',widenHint:'Only for this chat. You can take it back any time.',widenAllow:'Allow and continue',widenDecline:'Not now',widenAsk:'I allowed this chat to work on {{site}}. Go on with the task.',widenAllowed:'Allowed on {{site}}',widenDeclined:'Not allowed on {{site}}; what was done is kept',scopeSite:'Also works on {{site}}',inCindy:'In Cindy',inCindyRunning:'Still answering in Cindy…',inCindyOpen:'Open in Cindy',scopeStopped:'The site was taken back, so this answer was stopped.',scopeRemove:'Stop working on {{site}} in this chat',queuePaused:{stopped:'Stopped: the questions below wait until you go on.',failed:'The last question did not finish: the questions below wait until you go on.',restored:'Cindy Chrome restarted: the questions below were kept and wait for you.',pageChanged:'The page changed: the questions below were asked about the page before.'},queueResume:'Go on',queueResumeHere:'Ask about this page',queueFor:'About: {{title}}',queueImagesLost:'Pictures not kept',send:'Send',stop:'Stop',thinking:'Reading the page…',copy:'Copy',copied:'Copied',bubbleColor:'My message bubble',bubbleFollow:'Same as Cindy',bubbleCustom:'Custom colour',bubbleNames:{default:'Default',peach:'Peach',yellow:'Yellow',sage:'Sage',blue:'Blue',lavender:'Lavender',red:'Red'},truncated:'This answer is too long to show in full. Continue in Cindy to read the rest.',waitingInCindy:'Cindy is waiting for your OK before it goes on.',regenerate:'Regenerate',removeQuote:'Remove quote',historyEmpty:'No chats yet.',deleteChat:'Delete chat',deletedChat:'Deleted “{{title}}”',undo:'Undo',answering:'Answering…',noTask:'Ask something first, then continue in Cindy.',openFailed:'Could not open this chat in Cindy. Check that Cindy is running.',justNow:'just now',chatFailed:'Cindy ran into a problem answering this question. Try again or pick another model.',
    queueSend:'Send after this answer',askMore:'Ask a follow-up…',attach:'Add',addTabs:'Add tabs',addTabsHint:'Use other open pages in this question',prompts:'Quick prompts',actReview:'Auto',actReviewHint:'An AI model approves actions, which may take extra time; you confirm when needed.',actFull:'Full',actFullHint:'Routine actions are allowed directly, including files outside the workspace and network commands.',actLabel:'Permission: {{mode}}',modeNextTurn:'The answer under way keeps its permission; the new one applies from your next question.',promptsHint:'Type / in the box to open these',noTabs:'No other webpages are open in this window.',tabsLimit:'Up to 3 tabs',removeTab:'Remove tab',queued:'Queued',removeQueued:'Remove from queue',edit:'Edit and resend',toBottom:'Jump to latest',working:'Working…',worked:'Worked {{duration}}',stepCount:'{{n}} steps',stepOne:'1 step',waitingUser:'Cindy needs your OK before it goes on.',waitingStep:'Cindy needs your OK for this step: {{step}}',askTitle:{command:'Cindy wants to run a command','file-read':'Cindy wants to read files','file-write':'Cindy wants to change files',browser:'Cindy wants to take a step in the browser',plugin:'Cindy wants to use {{tool}}',tool:'Cindy wants to use {{tool}}'},questionTitle:'Cindy has a question for you',planTitle:'Cindy wants to start on this plan',deny:'Deny',allow:'Allow',allowInCindy:'Allow in Cindy',approveTitle:'Cindy needs your OK for this step',approveHint:'Allowing lets Cindy take this one step once, within two minutes.',approveAllow:'Allow this step',approveDeny:'Not now',approvedAsk:'I allow this step: {{step}}. Take it once, then continue.',approveKinds:{submit:'Submit',action:'Click',edit:'Change',choose:'Choose'},approveAfter:'Allow it now and it runs once this answer ends.',approveQueued:'Allowed: it runs once this answer ends.',approveAllowed:'Allowed',askedOn:'On {{page}}',readTranscript:'Read the video captions',allowOnce:'Allow once',handleInCindy:'Open in Cindy',submitAnswer:'Send answer',answerPlaceholder:'Or write your own answer',answeringNow:'Sending…',answeredNote:'Sent. Cindy carries on.',allowHint:'Confirm once more in the Cindy window that opened.',allowCancelled:'You cancelled in Cindy. This step is still waiting for you.',allowElsewhere:'This step has to be handled in Cindy.',allowBusy:'Cindy already has a confirmation open, or you just cancelled this one. Try again in a moment.',planCut:'The plan is longer than shown here.',searchChats:'Search chats',noChatMatch:'No matching chats.',reviewInCindy:'Review in Cindy',
    verbs:{search:'Searched',fetch:'Opened',run:'Ran',read:'Read',find:'Looked for',edit:'Edited',browse:'Browser',agent:'Delegated',tool:'Used',page:'Read page',click:'Clicked',type:'Typed in',key:'Pressed',choose:'Chose',hover:'Pointed at',drag:'Dragged',scroll:'Scrolled',open:'Opened',tabs:'Checked tabs',shot:'Took a screenshot',wait:'Waited for',close:'Closed',upload:'Uploaded'},thought:'Thought for {{duration}}',thoughtBrief:'Thought',moreSteps:'{{n}} more steps',workOverview:'{{n}} steps',workLooked:'{{n}} looked',workActed:'{{n}} acted',workFailed:'{{n}} failed',stepStates:{running:'In progress',done:'Done',failed:'Failed',skipped:'Not run',waiting:'Asked for your OK',unknown:'Outcome not confirmed'},stepErrors:{CONFIRMATION_REQUIRED:'Needs you to do it on the page',STEP_HALTED:'Pressed, but it turned into a step with consequences before the click, so the click was not sent; the page may have reacted to the press',REVIEW_REQUIRED:'Sent to Cindy\'s review first',PAGE_LEASE_FORBIDDEN:'Not available in the side panel',PAGE_LEASE_ENDED:'The page is no longer lent to Cindy',PAGE_LEASE_TAB_GONE:'The tab was closed',TAB_CLOSED:'The tab was closed',PAGE_OUT_OF_SCOPE:'Outside this site',CONTENT_NOT_READY:'The page content did not show up in time',PAGE_LOAD_TIMEOUT:'The page did not finish loading in time',STALE_REF:'The page changed; it is read again',PAGE_CHANGED:'The page changed; it is read again',ELEMENT_NOT_FOUND:'Not found on the page',ELEMENT_NOT_VISIBLE:'Not visible on the page',ELEMENT_DISABLED:'That control is turned off',SESSION_CHANGED:'The browser connection changed',TAB_ACCESS_FAILED:'Cindy cannot reach this page',PAGE_ACCESS:'Cindy cannot reach this page',PAGE_LEASE_TAB_UNREADABLE:'Cindy cannot read this page',SCREENSHOT_TIMEOUT:'Chrome did not take the screenshot in time',TAB_NOT_VISIBLE:'The tab is not showing, so no screenshot',WAIT_TIMEOUT:'Waited, and it did not happen in time',STOPPED:'You stopped Cindy on the page',INVALID_ELEMENT:'That element cannot take this step',OPTION_NOT_FOUND:'That option is not in the list',PAGE_OPERATION_FAILED:'The step was cut short; the page is checked again',SNAPSHOT_SUPERSEDED:'The page changed; it is read again',USER_WINDOW:'It would change the window you are using, so it was not done',EXTENSION_TIMEOUT:'The Chrome extension did not answer in time',REDIRECT_BLOCKED:'The page went to a site that is not allowed'},stepFailed:'This step did not work',today:'Today',yesterday:'Yesterday',earlier:'Earlier',withTabs:'{{n}} more tabs',
    updateManual:'Extension v{{version}} did not load. When tasks finish, reload Feige in Chrome’s extensions page.',updateReady:'Extension v{{version}} is ready. Close the side panel to update when work finishes. Idle panels on other tabs can update automatically.',imageNotSent:'The picture could not be added. Your question is still here. Add another picture or send again without it.',draftLabel:'Draft',reconnecting:'Reconnecting to Cindy… Your question has not been sent.',expandQuestion:'Show full question',myPrompts:'My prompts',builtinPrompts:'Built-in',noPromptMatch:'No matching prompt. Keep typing to ask it as is.',promptsSetting:'Quick prompts',promptsSettingHint:'Type / in the box to use them',promptName:'Name',promptText:'What Cindy should do',addPrompt:'Add',deletePrompt:'Delete prompt',
    builtins:[['Summarize','Summarize this page in a few short paragraphs.'],['Key points','List the key points of this page as bullets.'],['Explain simply','Explain the hard parts of this page in simple words.'],['Translate','Translate the main content of this page into Chinese, keeping its structure.'],['Action items','List the action items and decisions on this page, with who and when if stated.'],['Extract data','Extract the main data on this page into a table.']]};
  const zh={project:'项目',noProject:'对话',chatOrProject:'对话或选择项目',projectsHeading:'项目',searchProjects:'搜索项目',noProjectMatch:'没有匹配的项目。',projectHint:'在这个项目文件夹里运行，可以使用项目里的文件',projectLabel:'项目：{{name}}',projectsLoading:'正在读取项目…',projectsRetry:'重试',projectNextTurn:'新项目从下一个问题开始生效。',defaultModel:'默认模型',chooseModel:'选择模型',newChat:'新聊天',history:'历史对话',continueInCindy:'在 Cindy 中继续',opening:'正在 Cindy 中打开…',settings:'设置',back:'返回',target:'翻译为',webMode:'显示方式',bilingual:'双语',translationOnly:'仅译文',autoSite:'此网站自动翻译',autoSiteHint:'适用于 {{site}}',selectionButton:'选中文字时显示 Cindy 按钮',autoVideo:'打开视频时自动开启字幕',translationModel:'翻译和字幕使用的模型',translationModelHint:'网页翻译和视频字幕都用它',translationDefault:'跟随 Cindy',translationSaved:'已保存，之后的翻译使用这个模型。',stagePreparing:'正在准备…',stageQueued:'正在等待模型…',stageSending:'正在发送…',stageModel:'正在思考…',changeInCindy:'在 Cindy 中更改',panelTabs:'侧栏新开的标签页',tabGroup:'当前窗口分组',tabBehind:'当前窗口不分组',tabSeparate:'独立窗口',tabHereHint:'新页在后台打开。新组默认展开，手动收起后再加页也会保持收起。',tabBehindHint:'在当前窗口后台打开，不加入标签组。',tabSeparateHint:'在 Cindy 的独立后台窗口打开，与你的标签页分开。',tabGroups:'用绿色标记「Cindy」标签组',tabGroupsHint:'需标签组权限。点击组名可收起或展开。',tabWindowGroups:'给独立窗口的标签页分组',tabWindowHint:'用绿色「Cindy」标签组标出 Cindy 后台任务打开的页面。',agentWindow:'Cindy 任务的浏览器窗口',agentWindowDock:'收在{{dock}}',agentWindowDesk:'留在桌面',agentWindowDockHintMac:'不用时收在程序坞。需要截图时在其他窗口后面打开，任务停下后收回。',agentWindowDockHint:'不用时收在任务栏，截图时短暂显示。',agentWindowDeskHint:'打开时不抢焦点，留在桌面上你上次摆放的位置，不会自动收起。',dockMac:'程序坞',dockOther:'任务栏',groupDenied:'Chrome 未授予标签组权限，标签页打开方式保持不变。',
    ask:'问问当前网页…',askAny:'问 Cindy 任何问题…',emptyTitle:'问问这个网页',emptyTitleAny:'有什么可以帮你？',emptyBody:'发送时，Cindy 会读取你正在看的网页。',emptyBodyAny:'这次没有附带网页，直接提问即可。',
    suggest:{article:['总结这个网页','列出关键要点','用简单的话解释难懂的部分'],video:['总结这个视频','按顺序列出主要内容','有哪些关键结论？'],code:['总结这个页面','解释关键概念和用法','给一个示例'],pdf:['总结这份 PDF','列出关键结论','这份文档的结构是怎样的？']},
    privacy:'发送时会把网页文字交给你配置的 AI。',partial:'本次只读取了部分网页内容。',tabMoved:'有一个添加的标签页已经换了网页，这次没有带上它。',screenshot:'截取当前页面',screenshotHint:'把你现在看到的页面画面一起发给 Cindy',removeShot:'去掉截图',shotLabel:'页面截图',shotFailed:'没能截取这个页面，请确认它正显示在当前窗口里。',shotDropped:'这次没有带上截图：截图不是当前页面，或者这版 Cindy 还不能接收图片。',withShot:'附带页面截图',addToChat:'添加到对话',pageQuote:'网页上选中的文字，取消选中后自动去掉。',quotesMax:'一个问题最多带 8 段引用。',quotesCut:'引用的文字较多，发送时缩短了一部分。',shortcutHint:'随时按 {{keys}} 打开或关闭 Cindy。',addImage:'添加图片',addImageHint:'从电脑里选一张图片，和问题一起发送',imageLabel:'图片',removeImage:'去掉图片',withImage:'附带图片',imageFailed:'这张图片没能添加，请换一张 PNG、JPEG、WebP 或 GIF 图片。',imagesMax:'每次提问最多带 3 张图片，多出的没有添加。',imagesLimit:'每次最多带 3 张图片',imagesOne:'这次只带上了第一张图片：更新 Cindy 后可以一次发送多张。',imageDropped:'这次没有带上图片：请在 Cindy 中更新 Cindy Chrome 插件后再发送图片。',dropImage:'松开即可添加图片',queueFull:'最多排队 5 个问题，等一条回答完成后再发送这一条。',noText:'当前网页没有可读取的文字，Cindy 会自己查看页面。',upgrade:'请在 Cindy 中更新 Cindy Chrome 插件后使用网页聊天。',stopped:'已停止',stopping:'正在停止…',permissionLimited:'这次回答按「自动审批」运行：Cindy 里这个插件的 AI 设置不允许完全访问。',ranReviewed:'按自动审批运行',ranAsking:'按逐项确认运行',permissionAsking:'这次回答按 Cindy 的默认权限运行，有后果的操作逐项问你：Cindy 里这个插件的 AI 设置不允许所选的权限，或你在 Cindy 中没有允许。',permissionUnasked:'这次没能向你申请所选的权限（可能已有一个授权窗口开着，或 Cindy 正忙），先按默认权限运行，有后果的操作逐项问你；下次提问会再试。',permissionRetryInCindy:'之前申请所选权限没有完成，这次先按 Cindy 的默认权限运行，有后果的操作逐项问你。在 Cindy 中打开这个对话，可以在那里重新申请。',stageReconnecting:'正在接回这次回答…',stopUnconfirmed:'已停止等待，但 Cindy 没有确认停止：正在进行的那一步可能已经生效，请以页面为准。',unfinished:'未完成',resume:'继续完成剩下的',resumeAsk:'继续完成我上一个请求里还没做完的部分。',widenTitle:'要接着做，Cindy 需要在 {{site}} 上操作。',widenHint:'只对这个对话有效，可以随时收回。',widenAllow:'允许并继续',widenDecline:'不用了',widenAsk:'我允许这个对话在 {{site}} 上操作了，请接着完成刚才的任务。',widenAllowed:'已允许在 {{site}} 上操作',widenDeclined:'没有允许在 {{site}} 上操作，已完成的部分保留',scopeSite:'也可在 {{site}} 操作',inCindy:'在 Cindy 中',inCindyRunning:'Cindy 里还在回答…',inCindyOpen:'在 Cindy 中查看',scopeStopped:'已收回这个网站，当前回答也随之停止。',scopeRemove:'不再允许这个对话在 {{site}} 上操作',queuePaused:{stopped:'已停止：下面排队的问题等你决定再发。',failed:'上一条没有完成：下面排队的问题等你决定再发。',restored:'Cindy Chrome 重新启动过：下面排队的问题都保留着，等你决定再发。',pageChanged:'页面已经变了：下面排队的问题是针对之前的页面提的。'},queueResume:'继续发送',queueResumeHere:'按当前页面发送',queueFor:'针对：{{title}}',queueImagesLost:'图片未能保留',send:'发送',stop:'停止',thinking:'正在阅读网页…',copy:'复制',copied:'已复制',bubbleColor:'我的消息气泡颜色',bubbleFollow:'跟随 Cindy',bubbleCustom:'自定义颜色',bubbleNames:{default:'默认',peach:'蜜桃',yellow:'暖黄',sage:'鼠尾草绿',blue:'天蓝',lavender:'薰衣草紫',red:'浅红'},truncated:'回答太长，这里没有显示完。去 Cindy 里看完整内容。',waitingInCindy:'Cindy 里在等你确认，确认后才能继续。',regenerate:'重新生成',removeQuote:'去掉引用',historyEmpty:'还没有历史对话。',deleteChat:'删除对话',deletedChat:'已删除「{{title}}」',undo:'撤销',answering:'回答中…',noTask:'先问一个问题，再到 Cindy 中继续。',openFailed:'没能在 Cindy 中打开这个对话，请确认 Cindy 正在运行。',justNow:'刚刚',chatFailed:'Cindy 回答这个问题时出错了，请重试或换一个模型。',
    queueSend:'这条回答完成后发送',askMore:'继续聊一聊…',attach:'添加',addTabs:'添加标签页',addTabsHint:'把其他打开的网页一起带进这次提问',prompts:'快捷指令',actReview:'Auto',actReviewHint:'操作由 AI 模型审批，可能需要额外等待；必要时由你确认。',actFull:'Full',actFullHint:'常规操作直接允许，可访问工作区外文件和联网执行命令。',actLabel:'权限：{{mode}}',modeNextTurn:'正在进行的回答保持原来的权限，新的权限从下一次提问起生效。',promptsHint:'在输入框里输入 / 也能打开',noTabs:'这个窗口里没有其他可添加的网页。',tabsLimit:'最多添加 3 个',removeTab:'移除标签页',queued:'排队中',removeQueued:'取消排队',edit:'修改后重发',toBottom:'回到最新',working:'正在工作…',worked:'已工作 {{duration}}',stepCount:'{{n}} 步',stepOne:'1 步',waitingUser:'Cindy 需要你确认一个操作才能继续。',waitingStep:'Cindy 需要你确认这一步：{{step}}',askTitle:{command:'Cindy 想运行命令','file-read':'Cindy 想读取文件','file-write':'Cindy 想修改文件',browser:'Cindy 想在浏览器里执行一步',plugin:'Cindy 想使用 {{tool}}',tool:'Cindy 想使用 {{tool}}'},questionTitle:'Cindy 有问题想问你',planTitle:'Cindy 想按这份计划开始',deny:'拒绝',allow:'允许',allowInCindy:'去 Cindy 允许',approveTitle:'这一步需要你确认',approveHint:'允许后，Cindy 只会执行这一步一次，两分钟内有效。',approveAllow:'允许这一步',approveDeny:'不用了',approvedAsk:'我允许这一步：{{step}}。执行一次，然后继续。',approveKinds:{submit:'提交',action:'点击',edit:'修改',choose:'选择'},unnamed:{'this control':'页面上的一个控件','a spot between controls':'控件之间的空白处','a control':'页面上的一个控件','this link':'这个链接','a form':'这个表单','an editable area':'一个可编辑区域','a field that already has text':'一个已有内容的输入框','an element it could not identify':'一个无法识别的元素','a choice':'一个选项','a keyboard shortcut':'一个快捷键','a password or security code field':'密码或验证码输入框','file upload':'上传文件','drag and drop':'拖放','a link to another site':'通往其他网站的链接','Enter':'回车键'},approveAfter:'现在允许，这条回答结束后就执行这一步。',approveQueued:'已允许，这条回答结束后就执行这一步。',approveAllowed:'已允许',askedOn:'在「{{page}}」上',readTranscript:'已读视频字幕',allowOnce:'允许一次',handleInCindy:'去 Cindy 处理',submitAnswer:'提交回答',answerPlaceholder:'或者直接写你的回答',answeringNow:'正在提交…',answeredNote:'已提交，Cindy 会接着做。',allowHint:'请在弹出的 Cindy 窗口里再确认一次。',allowCancelled:'你在 Cindy 的确认框里取消了，这一步还在等你。',allowElsewhere:'这一步需要在 Cindy 里处理。',allowBusy:'Cindy 里已经开着一个确认框，或者你刚取消过这一步，稍等一下再试。',planCut:'计划比这里显示的更长。',searchChats:'搜索对话',noChatMatch:'没有匹配的对话。',reviewInCindy:'去 Cindy 确认',
    verbs:{search:'搜索',fetch:'访问',run:'运行',read:'读取',find:'查找',edit:'编辑',browse:'浏览器',agent:'委派',tool:'调用',page:'读取页面',click:'点击',type:'输入',key:'按键',choose:'选择',hover:'悬停',drag:'拖动',scroll:'滚动',open:'打开',tabs:'查看标签页',shot:'截图',wait:'等待',close:'关闭',upload:'上传'},thought:'思考 {{duration}}',thoughtBrief:'思考',moreSteps:'另有 {{n}} 步',workOverview:'共 {{n}} 步',workLooked:'查看 {{n}}',workActed:'操作 {{n}}',workFailed:'出错 {{n}}',stepStates:{running:'进行中',done:'已完成',failed:'失败',skipped:'未执行',waiting:'已请你确认',unknown:'结果未确认'},stepErrors:{CONFIRMATION_REQUIRED:'这一步需要你在页面上自己完成',STEP_HALTED:'已经按下，但点击前它变成了有后果的操作，所以没有点下去；页面可能已对按下有反应',REVIEW_REQUIRED:'先交给 Cindy 审批',PAGE_LEASE_FORBIDDEN:'侧边栏对话里不能用这种操作',PAGE_LEASE_ENDED:'这个页面已不再交给 Cindy 操作',PAGE_LEASE_TAB_GONE:'标签页已关闭',TAB_CLOSED:'标签页已关闭',PAGE_OUT_OF_SCOPE:'超出了当前网站',CONTENT_NOT_READY:'等了一会儿，页面内容还没出现',PAGE_LOAD_TIMEOUT:'页面没能及时加载完',STALE_REF:'页面已变化，需要重新读取',PAGE_CHANGED:'页面已变化，需要重新读取',ELEMENT_NOT_FOUND:'页面上找不到它',ELEMENT_NOT_VISIBLE:'它不在页面可见区域',ELEMENT_DISABLED:'这个控件当前不可用',SESSION_CHANGED:'浏览器连接已切换',TAB_ACCESS_FAILED:'Cindy 访问不了这个页面',PAGE_ACCESS:'Cindy 访问不了这个页面',PAGE_LEASE_TAB_UNREADABLE:'Cindy 读不了这个页面',SCREENSHOT_TIMEOUT:'Chrome 没能及时截图',TAB_NOT_VISIBLE:'标签页当前不在前面，截不了图',WAIT_TIMEOUT:'等到时限也没有出现',STOPPED:'你已在页面上停止 Cindy',INVALID_ELEMENT:'这个元素不能这样操作',OPTION_NOT_FOUND:'列表里没有这个选项',PAGE_OPERATION_FAILED:'这一步被中途打断，正在重新查看页面',SNAPSHOT_SUPERSEDED:'页面已变化，需要重新读取',USER_WINDOW:'这样会改变你正在用的窗口，没有执行',EXTENSION_TIMEOUT:'Chrome 扩展没有及时响应',REDIRECT_BLOCKED:'页面跳到了不允许的网站'},stepFailed:'这一步没有成功',today:'今天',yesterday:'昨天',earlier:'更早',withTabs:'另附 {{n}} 个标签页',
    updateManual:'扩展 v{{version}} 未能自动更新。任务结束后，请在 Chrome 扩展管理页重新加载 Feige。',updateReady:'扩展 v{{version}} 已就绪。收起侧栏后会在空闲时更新。其他标签页的侧栏没有待发内容时也能自动更新。',imageNotSent:'没能添加图片，问题尚未发送。请重新添加图片，或再次发送以略过这张图。',draftLabel:'草稿',reconnecting:'正在重新连接 Cindy，问题尚未发送。',expandQuestion:'展开完整问题',myPrompts:'我的指令',builtinPrompts:'内置',noPromptMatch:'没有匹配的指令，继续输入会按原文提问。',promptsSetting:'快捷指令',promptsSettingHint:'在输入框里输入 / 使用',promptName:'名称',promptText:'让 Cindy 做什么',addPrompt:'添加',deletePrompt:'删除指令',
    builtins:[['总结','用几段话总结这个网页。'],['要点','用列表列出这个网页的关键要点。'],['通俗解释','用简单的话解释这个网页里难懂的部分。'],['翻译','把这个网页的主要内容翻译成中文，保留原有结构。'],['行动项','列出这个网页里的待办事项和决定，写明负责人和时间（如果有）。'],['提取数据','把这个网页里的主要数据整理成表格。']]};
  Object.assign(en,{
    sent:'Sent',reading:'Reading pages',checkingTabs:'Checking tabs',closingTabs:'Closing temporary tabs',
    searching:'Searching the web',openingPage:'Opening page',readingFiles:'Reading content',editing:'Editing',runningCmd:'Running command',
    openedPages:'{{n}} pages opened',openedOne:'1 page opened',awaitingReply:'Thinking…',writing:'Writing the reply',
    confirm:'Waiting for you',keptTab:'This tab was kept because it could not be closed safely.',
    groupHint:'Pages Cindy opens are in a tab group. Allow tab group access to label it with a green “Cindy”.',groupHintAllow:'Allow',groupHintLater:'No thanks',
    noPageBadge:'No webpage attached',extraContext:'+{{n}} more',
    editQueued:'Edit in input box',previewImage:'Preview image',closePreview:'Close preview',
    historyAll:'All chats',historyThisSite:'This site',historyNoSiteMatch:'No chats on {{site}} yet.',
    sectionAppearance:'Appearance',sectionReading:'Translation & Subtitles',sectionTabs:'Tabs & Windows',sectionPrompts:'Quick Prompts',
    editPrompt:'Edit prompt',savePrompt:'Save',cancelEdit:'Cancel',
    connectGuideTitle:'Cindy is not connected',connectGuideBody:'Make sure Cindy is running with the Cindy Chrome plugin enabled.',
    upgradeGuideTitle:'Update Cindy Chrome',upgradeGuideBody:'Update the Cindy Chrome plugin in Cindy to unlock webpage chat.',
    openCindy:'Open Cindy',recheckConnection:'Check again',checkingConnection:'Checking…',
  });
  Object.assign(zh,{
    sent:'已发送',reading:'正在查阅网页',checkingTabs:'正在核对标签页',closingTabs:'正在关闭临时页',
    searching:'正在搜索',openingPage:'正在打开网页',readingFiles:'正在读取内容',editing:'正在编辑',runningCmd:'正在运行命令',
    openedPages:'已打开 {{n}} 页',openedOne:'已打开 1 页',awaitingReply:'正在思考…',writing:'正在回复',
    confirm:'等你确认',keptTab:'无法确认能否安全关闭，已保留此页。',
    groupHint:'Cindy 打开的网页已放进标签组。允许访问标签组后，这个组会显示为绿色的「Cindy」。',groupHintAllow:'允许',groupHintLater:'不用了',
    noPageBadge:'未关联网页',extraContext:'+{{n}} 项',
    editQueued:'放回输入框修改',previewImage:'查看大图',closePreview:'关闭预览',
    historyAll:'全部对话',historyThisSite:'当前网站',historyNoSiteMatch:'{{site}} 还没有历史对话。',
    sectionAppearance:'外观',sectionReading:'网页翻译与字幕',sectionTabs:'标签页与窗口',sectionPrompts:'快捷指令',
    editPrompt:'编辑指令',savePrompt:'保存',cancelEdit:'取消',
    connectGuideTitle:'尚未连接到 Cindy',connectGuideBody:'请确认 Cindy 客户端正在运行，并已开启 Cindy Chrome 插件。',
    upgradeGuideTitle:'需要更新 Cindy Chrome',upgradeGuideBody:'请在 Cindy 中更新 Cindy Chrome 插件以使用网页对话功能。',
    openCindy:'打开 Cindy',recheckConnection:'重新检查',checkingConnection:'正在检查…',
  });
  let locale='en',copy=en,tab=null,windowId,lookup=0,ready=false,configured=false,connectError=null,features=[],chat=null;
  let recall=-1,recalling=false;
  const pageable=t=>!!t&&/^https?:/.test(t.url||'');
  const attached=()=>!!chat&&pageable(tab)&&!chat.detached;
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
  function connect(){
    port=chrome.runtime.connect({name:'cindy-chat'});
    needsWatch=true;
    port.onMessage.addListener(onPortMessage);
    // The background restarted (an update or Chrome's idle timer): reconnect and show the same chat.
    port.onDisconnect.addListener(()=>{
      port=null;pendingUpdate=null;paintUpdate();scheduleSync();dropUndo();
      for(const waiter of configWaiters)waiter.reject(Error('CINDY_DISCONNECTED'));
      configWaiters=[];
      for(const done of mediaWaiters.values())done(null);
      for(const done of shotFullWaiters.values())done(null);
      setTimeout(()=>{
        connect();flushDraft();refresh(true).catch(()=>{});
        if(!$('history-view').hidden)send({type:'history',open:true});
        configure().then(()=>loadModels()).catch(()=>{});
      },200);
    });
  }
  const send=m=>{
    if(!port)return false;
    try{port.postMessage(m);return true;}catch{return false;}
  };
  // A chat opened in Cindy may go on there: while the panel is in view, what is asked there is read back.
  let syncTimer=null,syncChat=null,syncDelay=0;
  function scheduleSync(immediate=false){
    const id=port&&chat?.inCindy&&!chat.pending&&!document.hidden&&!$('messages').hidden?chat.id:null;
    const delay=chat?.messages.at(-1)?.running?1500:4500;
    if(id===syncChat&&delay===syncDelay&&!immediate)return;
    clearInterval(syncTimer);syncChat=id;syncDelay=delay;
    if(!id)return;
    const sync=()=>send({type:'sync',chatId:id});
    if(immediate)sync();
    syncTimer=setInterval(sync,delay);
  }
  const tabInfo=t=>t&&{id:t.id,url:t.url||'',title:t.title||'',favIconUrl:t.favIconUrl||''};
  const watch=()=>{needsWatch=!send({type:'watch',tab:tabInfo(tab)});};
  function configure(){
    return new Promise((resolve,reject)=>{configWaiters.push({resolve,reject});send({type:'config'});});
  }
  function reportUpdateIdle(){
    if(!pendingUpdate||pendingUpdate.manual)return;
    const idle=document.hidden&&ownTab!=null&&tab?.id===ownTab&&chat&&!chat.pending&&!pendingDraft&&!$('question').value&&
      !imageJobs.size&&!callWaiters.size&&!undoable&&!document.querySelector('dialog[open]')&&
      ![...document.querySelectorAll('.prompt-form input,.prompt-form textarea')].some(field=>field.value);
    send({type:'updateIdle',version:pendingUpdate.version,tabId:idle?ownTab:null});
  }
  function onPortMessage(m){
    if(m?.type==='extensionUpdate'){
      pendingUpdate=m.version?m:null;
      paintUpdate();reportUpdateIdle();
      return;
    }
    if(m?.type==='config'){
      const waiters=configWaiters;configWaiters=[];
      if(m.ok){configured=true;connectError=null;if(typeof m.userBubble==='string'){appBubble=m.userBubble;paintBubble();}locale=m.locale||'en';features=m.features||[];labels();if(features.includes('webpage-chat-projects-v1'))loadProjects().catch(()=>{});ready=features.includes('webpage-chat-v1');if(!ready)setStatus(copy.upgrade);else if($('status').textContent===copy.upgrade)setStatus('');render();controls();for(const w of waiters)w.resolve(m);}
      else for(const w of waiters)w.reject(Error(m.error||'CINDY_DISCONNECTED'));
      return;
    }
    if(m?.type==='media'){mediaWaiters.get(m.id)?.(m);return;}
    if(m?.type==='shotFull'){shotFullWaiters.get(m.id)?.(m);return;}
    if(m?.type==='call'){callWaiters.get(m.id)?.(m);return;}
    if(m?.type==='bubble'){appBubble=m.userBubble||'default';paintBubble();return;}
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
    if(m?.type==='stream'){if(chat?.pending&&chat.id===m.chatId&&(!m.runId||m.runId===chat.pending.id)){Object.assign(chat.pending,{text:m.text,stage:m.stage,stopping:m.stopping===true,steps:Array.isArray(m.steps)?m.steps:[],timeline:Array.isArray(m.timeline)?m.timeline:[],waiting:m.waiting===true,interaction:m.interaction||null,answering:m.answering||null,answered:m.answered||null});paintStream();}return;}
    if(m?.type==='history'){paintHistory(m.items||[]);return;}
    if(m?.type==='continued'){if(m.chatId!==chat?.id)return;$('continue').disabled=false;
      if(m.ok){setStatus('');chat.inCindy=true;scheduleSync(true);}else setStatus(m.error==='NO_TASK'?copy.noTask:copy.openFailed,true);}
  }
  let appliedRestore=null,wasPending=false,allowing=null,openShortcut='',localNote=null,focusedAsk=null;
  function applyChat(next){
    if(next)withQuoteEdits(next);
    const previous=chat,switched=next?.id!==previous?.id;chat=next;
    scheduleSync();
    if(switched)for(const done of mediaWaiters.values())done(null);
    globalThis.CindyMarkdown.configure({mediaScope:chat?.id,mediaPaused:!!chat?.pending});
    const ended=!switched&&wasPending&&!chat?.pending;wasPending=!!chat?.pending;
    const box=$('question');
    if(switched){
      flushDraft();menu.close();picker.close();
      box.value=chat?.draft||'';appliedRestore=chat?.restore??null;recall=-1;grow();
    }
    // Questions given back (a failure, Stop with questions waiting, or Edit) join what is being typed
    // instead of replacing it: they come first, since they were asked first.
    else if(chat?.restore&&chat.restore!==appliedRestore){
      appliedRestore=chat.restore;
      const typed=box.value.trim(),back=(chat.draft||'').trim();
      box.value=!typed?back:!back||back.includes(typed)?back||typed:back+'\n'+typed;
      recall=-1;grow();scheduleDraft();flushDraft();
    }
    const n=chat?.notice;
    // A catch-all error says what actually happened underneath, so it can be acted on.
    // A failure nothing names still carries its code, so it can be looked up or reported.
    if(n?.error){
      const said=n.error==='TASK_TRANSLATION_ERROR'?copy.chatFailed:U.error(n.error,locale);
      const code=said===U.error('UNKNOWN_ERROR',locale)&&!n.detail?(locale==='zh-CN'?'（错误码：':' (Code: ')+U.errorDetail(n.error)+(locale==='zh-CN'?'）':')'):'';
      setStatus(said+code+(n.detail?(locale==='zh-CN'?'（详情：':' (Details: ')+n.detail+(locale==='zh-CN'?'）':')'):''),true);
    }
    else if(n?.key)setStatus(copy[n.key]||'',false);
    // A note about the picture being added to this chat stays while an answer runs, until the question
    // it goes with is sent; another chat never shows it.
    else if(switched||ended||chat?.pending){const own=localNote&&localNote.chatId===chat?.id?localNote:null;if(configured&&!ready)setStatus(copy.upgrade);else setStatus(own?.text||'',!!own?.error);}
    paintContext();paintBarContext();controls();
    if(switched||!chat||chat.title!==previous.title||chat.url!==previous.url||chat.widen!==previous.widen||chat.pending?.id!==previous.pending?.id||
        !sameSnapshot(chat.approval,previous.approval)||!sameSnapshot(chat.messages,previous.messages))render();
    else if(chat.pending)paintStream();
    if(document.hidden)reportUpdateIdle();
  }

  $('new-chat').append(icon('pen',16));$('history').append(icon('history',16));$('continue').append(icon('external',15));$('send').append(icon('up',15,2.25));

  function setStatus(text,error=false){$('status').textContent=text||'';$('status').classList.toggle('error',!!text&&error);}
  function labels(){copy=locale==='zh-CN'?zh:en;document.documentElement.lang=locale;
    for(const [id,label] of [['new-chat',copy.newChat],['history',copy.history],['continue',copy.continueInCindy],['settings',copy.settings],['send',copy.send],['stop',copy.stop],['attach',copy.attach],['to-bottom',copy.toBottom]]){$(id).setAttribute('aria-label',label);$(id).title=label;}
    $('composer').dataset.drop=copy.dropImage;paintUpdate();paintContext();paintBarContext();$('model').title=copy.chooseModel;picker?.paintTrigger();paintAct?.();paintProject?.();paintGroupHint();}
  function paintBarContext(){
    const bar=$('bar-context');if(!bar)return;
    const inChat=!$('messages').hidden&&!!chat&&(chat.messages.length>0||!!chat.pending);
    if(!inChat){bar.hidden=true;bar.replaceChildren();return;}
    const withPage=attached();
    const extras=(chat.tabs?.length||0)+(chat.sites?.length||0);
    bar.replaceChildren();
    bar.classList.toggle('detached',!withPage);
    if(withPage){
      const iconBox=el('span','bar-context-icon');
      const fav=tab?.favIconUrl||chat.favicon||'';
      if(/^(https?:|data:image\/)/.test(fav)){const img=el('img','favicon');img.alt='';img.src=fav;img.onerror=()=>iconBox.replaceChildren(icon('globe',13));iconBox.append(img);}
      else iconBox.append(icon('globe',13));
      let host='';try{host=new URL(tab.url).hostname.replace(/^www\./,'');}catch{}
      const title=tab?.title?.trim()||host||tab?.url||'';
      bar.append(iconBox,el('span','bar-context-title',title));
      bar.title=tab.url||title;
    }else{
      const iconBox=el('span','bar-context-icon');iconBox.append(icon('chat',13));
      bar.append(iconBox,el('span','bar-context-title',copy.noPageBadge));
      bar.title=copy.noPageBadge;
    }
    if(extras>0)bar.append(el('span','bar-context-extra',copy.extraContext.replace('{{n}}',extras)));
    bar.hidden=false;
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
  // An empty box keeps its resting height: while the panel is still sliding open it is a few pixels
  // wide, and measuring then counts the placeholder wrapped one character per line.
  const autoSize=CSS.supports('field-sizing','content');
  function grow(){
    if(!autoSize){
      const q=$('question');q.style.height='auto';
      if(q.value)q.style.height=q.scrollHeight+'px';
    }
    paintCount();
  }
  // A draft is measured again once the panel has its real width.
  if(!autoSize&&typeof ResizeObserver==='function'){let width=0;new ResizeObserver(entries=>{const w=Math.round(entries[0].contentRect.width);if(w!==width){width=w;grow();}}).observe($('question'));}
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
    yes.onclick=()=>{yes.disabled=true;const model=routeFor(selection),modelName=(selection&&picker.resolveName(selection))||defaultModelName||'';send({type:'widen',chatId:chat.id,site,allow:true,question:copy.widenAsk.replace('{{site}}',site),...(model?{route:model}:{}),modelName});};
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
  const boxQuotes=()=>[...(chat?.quotes||[]),...(chat?.live?[{id:'live',text:chat.live}]:[])];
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
  function focusEnd(){const box=$('question');box.focus();box.setSelectionRange(box.value.length,box.value.length);}
  function addQuote(value){
    const text=value.trim();if(!chat||!text)return;
    if(!(chat.quotes||[]).some(q=>q.text===text)){
      if((chat.quotes||[]).length>=MAX_QUOTES){setStatus(copy.quotesMax,true);focusEnd();return;}
      const id=crypto.randomUUID();chat.quotes=[...(chat.quotes||[]),{id,text}];if(chat.live===text)chat.live=null;
      quoteEdits.push({chatId:chat.id,id,text,at:Date.now()});paintContext();send({type:'addQuote',chatId:chat.id,id,text});
    }
    focusEnd();
  }
  function removeQuote(id){
    if(!chat)return;
    quoteEdits=quoteEdits.filter(e=>!(e.chatId===chat.id&&e.id===id));
    quoteEdits.push({chatId:chat.id,id,remove:true,text:id==='live'?chat.live:'',at:Date.now()});
    if(id==='live')chat.live=null;else chat.quotes=(chat.quotes||[]).filter(q=>q.id!==id);
    hideTip();paintContext();send({type:'removeQuote',chatId:chat.id,id});$('question').focus();
  }
  let contextState=null,queueState=null;
  function paintContext(){
    const state=[chat?.id,locale,boxQuotes(),chat?.shots,chat?.tabs,chat?.sites];
    if(chat?.detached)send({type:'detach',chatId:chat.id,detached:false});
    const question=$('question'),label=chat?.messages.length||chat?.pending?copy.askMore:attached()?copy.ask:copy.askAny;
    if(question.placeholder!==label){question.placeholder=label;question.setAttribute('aria-label',label);}
    paintQueue();
    if(sameSnapshot(contextState,state))return;
    contextState=state;
    const row=$('context'),oldCount=row.childElementCount;
    row.replaceChildren();
    // Quotes, like the app's: those added first, then what is selected on the page; each can be removed.
    for(const q of boxQuotes()){
      const c=quoteChip(q.text,{live:q.id==='live'});c.dataset.quoteId=q.id;
      const x=iconButton('quote-close','x',copy.removeQuote,12);x.onclick=()=>removeQuote(q.id);c.append(x);row.append(c);
    }
    if(!tip.hidden&&!tipFor?.isConnected)hideTip();
    // Pictures go with the question in the order they were added, so several are numbered.
    const shots=chat?.shots||[];
    shots.forEach((shot,i)=>{
      const upload=shot.kind==='upload',label=(upload?copy.imageLabel:copy.shotLabel)+(shots.length>1?' '+(i+1):'');
      const c=el('div','chip shot');c.title=label;
      const preview=el('button','chip-preview');preview.type='button';preview.setAttribute('aria-label',copy.previewImage+' · '+label);
      const mark=el('span','chip-icon');
      const img=el('img','shot-thumb');img.alt='';img.src='data:image/jpeg;base64,'+shot.thumb;mark.append(img);
      preview.append(mark,el('span','chip-text',label));
      preview.onclick=()=>openImageLightbox('data:image/jpeg;base64,'+shot.thumb,label,shot.id);
      c.append(preview);
      const x=iconButton('chip-close','x',(upload?copy.removeImage:copy.removeShot)+(shots.length>1?' '+(i+1):''),12);x.onclick=()=>{if(localNote?.chatId===chat.id){localNote=null;setStatus('');}send({type:'unshot',chatId:chat.id,id:shot.id});};c.append(x);row.append(c);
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
    if(row.childElementCount>oldCount)row.scrollTop=row.scrollHeight;
  }
  // Questions sent while an answer is being written wait here, in order.
  // Paused (after Stop, a failure, a restart, or a page change), they wait for the user to go on.
  function paintQueue(){
    const state=[chat?.id,locale,chat?.queue,chat?.queuePaused];
    if(sameSnapshot(queueState,state))return;
    queueState=state;
    const box=$('queue');box.replaceChildren();
    const paused=chat?.queuePaused&&chat.queue?.length?chat.queuePaused:null;
    if(paused){
      const head=el('div','queue-paused');head.append(el('span','queue-paused-text',copy.queuePaused[paused]||''));
      const go=el('button','queue-resume',paused==='pageChanged'?copy.queueResumeHere:copy.queueResume);go.type='button';go.onclick=()=>send({type:'resumeQueue',chatId:chat.id});
      head.append(go);box.append(head);
    }
    (chat?.queue||[]).forEach((item,index,queue)=>{
      const label=queue.length>1?copy.queued+' '+(index+1)+'/'+queue.length:copy.queued;
      const row=el('div','queued'+(paused?' paused':''));row.append(el('span','queued-label',label));
      const text=el('span','queued-text');text.append(el('span','queued-question',item.question));
      const notes=[item.page?copy.queueFor.replace('{{title}}',item.page.title||item.page.url):'',item.lostImages?copy.queueImagesLost:''].filter(Boolean);
      if(notes.length)text.append(el('span','queued-note',notes.join(' · ')));
      row.append(text);row.title=item.question;
      const editBtn=iconButton('queued-action queued-edit','pen',copy.editQueued,12);editBtn.onclick=()=>{send({type:'editQueue',chatId:chat.id,id:item.id});$('question').focus();};
      const x=iconButton('chip-close','x',copy.removeQueued,12);x.onclick=()=>send({type:'unqueue',chatId:chat.id,id:item.id});row.append(editBtn,x);box.append(row);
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
  const readPiece=(url,offset,chatId)=>new Promise(resolve=>{
    const id=crypto.randomUUID();
    const done=m=>{clearTimeout(timer);mediaWaiters.delete(id);resolve(m);};
    const timer=setTimeout(()=>done(null),60000);
    mediaWaiters.set(id,done);
    if(!send({type:'media',id,chatId,url,offset}))done(null);
  });
  const loadMedia=async(url,progress)=>{
    if(!chat)return undefined;
    const chatId=chat.id,pieces=[];let offset=0;
    for(;;){
      const piece=await readPiece(url,offset,chatId);
      if(chat?.id!==chatId||!piece?.data)return null;
      if(/^image\//.test(piece.mimeType))return {url:`data:${piece.mimeType};base64,${piece.data}`,mimeType:piece.mimeType};
      pieces.push(Uint8Array.from(atob(piece.data),c=>c.charCodeAt(0)));
      if(piece.nextOffset===undefined)return {url:URL.createObjectURL(new Blob(pieces,{type:piece.mimeType})),mimeType:piece.mimeType};
      offset=piece.nextOffset;progress?.(Math.min(99,Math.round(offset/(piece.size||offset)*100)));
    }
  };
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
    const core=globalThis.CindyRichCore,root=document.documentElement,style=getComputedStyle(root);
    const roles=['--sp-text','--sp-secondary-mid','--sp-tertiary'].map(name=>style.getPropertyValue(name).trim()).filter(v=>/^#[0-9a-f]{6}$/i.test(v));
    const colors=core.resolveUserBubbleColors(core.parseUserBubblePreference(ownBubble==='follow'?appBubble:ownBubble),bubbleDark.matches?'dark':'light',roles);
    // Quote pills in your bubble take a shade between its fill and outline, as in the app.
    const chip=colors?core.userBubbleChipColors(colors):null;
    for(const [name,value] of [['--sp-user-bg',colors?.background],['--sp-user-border',colors?.border],['--sp-user-text',colors?.foreground],['--sp-user-chip',chip?.background],['--sp-user-chip-border',chip?.border]])
      if(value)root.style.setProperty(name,value);else root.style.removeProperty(name);
  }
  const setBubble=value=>{ownBubble=value;paintBubble();chrome.storage?.local?.set({cindyUserBubble:value})?.catch?.(()=>{});};
  chrome.storage?.local?.get('cindyUserBubble').then(r=>{if(typeof r?.cindyUserBubble==='string')ownBubble=r.cindyUserBubble;paintBubble();}).catch(()=>{});
  chrome.storage?.onChanged?.addListener((changes,area)=>{if(area==='local'&&changes.cindyUserBubble){ownBubble=changes.cindyUserBubble.newValue||'follow';paintBubble();}});
  bubbleDark.addEventListener?.('change',paintBubble);
  window.addEventListener('focus',()=>send({type:'bubble'}));
  let stuck=true;
  globalThis.CindyMarkdown.configure({openTask:()=>{if(chat)send({type:'continue',chatId:chat.id});},loadMedia,changed:()=>{const list=$('messages');if(stuck)list.scrollTop=list.scrollHeight;paintToBottom();}});
  let streamNode=null;
  function copyButton(text){
    const c=iconButton('icon-button','copy',copy.copy,14);
    c.onclick=async()=>{try{await navigator.clipboard.writeText(globalThis.CindyRichAnswer?.text(text)??text);c.replaceChildren(icon('check',14));c.title=copy.copied;c.classList.add('done');setTimeout(()=>{c.replaceChildren(icon('copy',14));c.title=copy.copy;c.classList.remove('done');},1500);}catch{}};
    return c;
  }
  const {sameSnapshot}=globalThis.CindyChatView;
  const messageList=globalThis.CindyChatView.create({list:$('messages'),messageRow,updateTurnAction,approvalCard});
  let shownFor=null,emptyState=null;
  function resetMessages(){
    clearInterval(elapsedTimer);elapsedNode=streamNode=null;
    messageList.reset();workOpen.clear();hideTip();
  }
  const nearEnd=list=>list.scrollHeight-list.scrollTop-list.clientHeight<48;
  function render(){
    const list=$('messages'),switched=shownFor!==chat?.id;
    if(switched){
      resetMessages();emptyState=null;shownFor=chat?.id;
    }
    if(!chat?.messages.length&&!chat?.pending){
      const state=[attached(),tab?.url,tab?.title,openShortcut,locale,ready,configured,connectError];
      if(sameSnapshot(state,emptyState))return;
      if(!switched)resetMessages();
      emptyState=state;
      $('to-bottom').hidden=true;stuck=true;
      const withPage=attached(),box=el('div','empty'),mark=el('img','empty-mark');mark.alt='';mark.src='icons/mark-48.png';
      const lead=el('p','empty-lead',withPage?tab.title?.trim()||copy.emptyBody:copy.emptyBodyAny);
      if(withPage)lead.title=lead.textContent;
      box.append(mark,el('h1',undefined,withPage?copy.emptyTitle:copy.emptyTitleAny),lead);
      if(connectError||(configured&&!ready)){
        const card=el('div','connect-card');
        card.append(el('div','connect-card-title',connectError?copy.connectGuideTitle:copy.upgradeGuideTitle),el('p','connect-card-body',connectError?copy.connectGuideBody:copy.upgradeGuideBody));
        const actions=el('div','connect-card-actions');
        const openBtn=el('button','waiting-action primary',copy.openCindy);openBtn.type='button';openBtn.onclick=()=>chrome.tabs.create({url:'cindy://plugins/my-browser'}).catch(()=>{});
        const retryBtn=el('button','waiting-action',copy.recheckConnection);retryBtn.type='button';
        retryBtn.onclick=async()=>{retryBtn.disabled=true;retryBtn.textContent=copy.checkingConnection;try{await configure();if(features.includes('webpage-chat-models-v1'))loadModels();setStatus('');}catch(e){connectError=e?.message||'CINDY_DISCONNECTED';setStatus(U.error(connectError,locale),true);render();}finally{if(retryBtn.isConnected){retryBtn.disabled=false;retryBtn.textContent=copy.recheckConnection;}}};
        actions.append(openBtn,retryBtn);card.append(actions);box.append(card);
      }
      // Suggested questions sit together in one card, like the app's quick starts; the send arrow shows on the one under the pointer.
      if(withPage){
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
      list.replaceChildren(box);return;
    }
    const follow=switched||!!emptyState||(list.hidden?stuck:nearEnd(list));
    emptyState=null;
    const nextStream=messageList.update(chat,{locale,ready,askedOn:copy.askedOn,animate:!switched});
    if(nextStream!==streamNode){
      clearInterval(elapsedTimer);elapsedNode=null;streamNode=nextStream;
    }
    if(tipFor&&!tipFor.isConnected)hideTip();
    if(streamNode)paintStream(follow);
    else if(follow)list.scrollTop=list.scrollHeight;
    stuck=follow;paintToBottom();
  }

  function updateTurnAction(row,user,enabled){
    const actions=row.querySelector(user?':scope > .turn-actions':':scope > .meta');
    if(!actions)return;
    const current=actions.querySelector('.turn-action');
    if(!enabled){current?.remove();return;}
    if(current)return;
    const button=iconButton('icon-button turn-action',user?'pen':'refresh',user?copy.edit:copy.regenerate,14);
    button.disabled=!user&&!ready;
    button.onclick=user?()=>{send({type:'edit',chatId:chat.id});$('question').focus();}:()=>ask({regenerate:true});
    actions.insertBefore(button,actions.querySelector(':scope > :not(.icon-button)'));
  }

  function messageRow(item,index,last,fresh){
      if(item.role==='user'){
        const row=el('div','turn user'+(fresh?' fresh':'')),p=el('div','message user');
        row.dataset.selectionQuoteScope='';
        const quoted=item.quotes||(item.quote?[item.quote]:[]);
        if(quoted.length){const box=el('div','user-quotes');for(const text of quoted){const chip=quoteChip(text);chip.tabIndex=0;box.append(chip);}p.append(box);}
        const pictures=item.shots||(item.shot?[item.shot]:[]);
        if(pictures.length){const box=el('div','user-shots'+(pictures.length>1?' several':''));for(const shot of pictures){const img=el('img','user-shot');const alt=shot.kind==='upload'?copy.withImage:copy.withShot;img.alt=alt;img.title=copy.previewImage;img.src='data:image/jpeg;base64,'+shot.thumb;img.tabIndex=0;img.setAttribute('role','button');img.onclick=()=>openImageLightbox(img.src,alt);img.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openImageLightbox(img.src,alt);}};box.append(img);}p.append(box);}
        const body=el('div','user-text',item.text);body.dataset.selectionQuoteBody='';p.append(body);
        // A long question shows its first ten lines; the rest opens in place.
        if(item.text.length>600||item.text.split('\n').length>10){
          body.classList.add('clamped');const more=el('button','show-more');more.type='button';more.setAttribute('aria-label',copy.expandQuestion);more.append(icon('down',12));
          more.onclick=()=>{body.classList.remove('clamped');more.remove();};p.append(more);
        }
        if(item.tabs?.length){const t=el('div','user-tabs');t.title=item.tabs.map(x=>x.title).join('\n');t.append(icon('window',12),el('span',undefined,copy.withTabs.replace('{{n}}',item.tabs.length)));p.append(t);}
        const actions=el('div','turn-actions');actions.append(copyButton(item.text));
        if(item.inCindy)actions.append(el('span','tag',copy.inCindy));
        row.append(p,actions);return row;
      }
      const p=el('div','message assistant');p.dataset.selectionQuoteScope='';
      const work=timelineOf(item),liveInCindy=item.running&&work.length>0;
      if(liveInCindy){
        const time=el('span','elapsed',elapsed(item)),group=workGroup(work,{key:'c'+item.cindyId,label:copy.working,live:true,time});p.append(group);
        const placeTail=()=>{p.querySelector(':scope > .work-tail')?.remove();const tail=group.open?null:workTail(work);if(tail)group.after(tail);};
        placeTail();group.addEventListener('toggle',placeTail);
        const tick=setInterval(()=>{if(!time.isConnected){clearInterval(tick);return;}time.textContent=elapsed(item);},1000);
      }else if(work.length)p.append(workGroup(work,{key:'m'+item.at,label:copy.worked.replace('{{duration}}',duration(item.worked||0))}));
      if(item.text&&!liveInCindy){const body=markdown(item.text,chat.id+':'+(item.cindyId||item.at||index));body.dataset.selectionQuoteBody='';p.append(body);}
      if(item.truncated)p.append(el('div','turn-note',copy.truncated));
      // Still being answered in Cindy: it is watched and stopped there.
      if(item.running){const note=el('div','in-cindy-running'+(item.waiting?' needs-user':''),item.waiting?copy.waitingInCindy:copy.inCindyRunning),go=el('button','turn-resume',item.waiting?copy.handleInCindy:copy.inCindyOpen);go.type='button';go.onclick=()=>{go.disabled=true;send({type:'continue',chatId:chat.id});setTimeout(()=>{go.disabled=false;},3000);};note.append(go);p.append(note);}
      const meta=el('div','meta');if(item.text)meta.append(copyButton(item.text));
      if(item.inCindy)meta.append(el('span','tag',copy.inCindy));
      if(item.stopped)meta.append(el('span','tag',copy.stopped));
      // A turn that ended partway keeps what it did; the user finishes it rather than asking again.
      if(item.failed){
        meta.append(el('span','tag failed',copy.unfinished));
        p.append(el('div','turn-error',U.error(item.failed,locale)));
        if(last){const go=el('button','turn-resume',copy.resume);go.type='button';go.disabled=!ready;go.onclick=()=>{const model=routeFor(selection),modelName=(selection&&picker.resolveName(selection))||defaultModelName||'';send({type:'ask',chatId:chat.id,question:copy.resumeAsk,resume:true,...(model?{route:model}:{}),modelName});};meta.append(go);}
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
  // While scrolled up, a button brings the latest message back; new text does not pull the view down.
  function paintToBottom(){const list=$('messages');$('to-bottom').hidden=list.hidden||list.scrollHeight-list.scrollTop-list.clientHeight<160;}
  new ResizeObserver(()=>{
    const list=$('messages');
    if(list.hidden)return;
    if(stuck&&!list.querySelector('.empty'))list.scrollTop=list.scrollHeight;
    paintToBottom();
  }).observe($('messages'));
  $('to-bottom').append(icon('arrowDown',15));
  $('to-bottom').onclick=()=>{const list=$('messages');list.scrollTo({top:list.scrollHeight,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});};
  $('messages').addEventListener('scroll',()=>{const list=$('messages');if(!list.hidden)stuck=nearEnd(list);paintToBottom();},{passive:true});
  // Seconds since the question was sent, next to the stage, until the answer starts.
  let elapsedTimer=null,elapsedNode=null;
  const elapsed=p=>{
    const s=Math.max(0,Math.floor((Date.now()-(p.started||Date.now()))/1000));
    return locale==='zh-CN'?(s<60?s+' 秒':Math.floor(s/60)+' 分 '+s%60+' 秒'):s<60?s+'s':Math.floor(s/60)+'m '+String(s%60).padStart(2,'0')+'s';
  };
  function stageLabel(p){
    if(p.stage==='opening-task')return copy.stagePreparing;
    if(p.stage==='reconnecting')return copy.stageReconnecting;
    if(p.stage==='queued')return copy.stageQueued;
    if(p.stage==='submitting-task')return copy.stageSending;
    if(['model','accepted','generating'].includes(p.stage))return copy.stageModel;
    return attached()?copy.thinking:copy.stagePreparing;
  }
  // Seconds or minutes, as the app says how long it worked.
  function duration(ms){const s=Math.max(1,Math.round(ms/1000));if(locale==='zh-CN')return s<60?s+' 秒':Math.floor(s/60)+' 分 '+(s%60)+' 秒';return s<60?s+'s':Math.floor(s/60)+'m '+String(s%60).padStart(2,'0')+'s';}
  // The tool calls behind an answer, like the app's work group: a summary line that opens into one
  // line per step. A group keeps the open state the user gave it while the chat repaints.
  const workOpen=new Map();
  // A run as the app shows a turn's work: a header that folds it, then in order what the agent said and
  // each step on a rail of dots (done, live, failed, not run). Older answers only have plain steps.
  const LOOKING=new Set(['page','tabs','shot','read','find','search','fetch']);
  const timelineOf=item=>Array.isArray(item?.timeline)&&item.timeline.length?item.timeline:(Array.isArray(item?.steps)?item.steps:[]).map(s=>({type:'step',kind:s.kind,detail:s.detail,status:'done'}));
  function workItem(item){
    if(item.type==='text'){const note=el('li','work-note');note.append(markdown(item.text));return note;}
    if(item.type==='more')return el('li','work-more',copy.moreSteps.replace('{{n}}',item.count));
    if(item.type==='think'){
      const row=el('li','work-step work-think');row.dataset.status='done';
      row.append(el('span','work-verb',item.ms>=1000?copy.thought.replace('{{duration}}',duration(item.ms)):copy.thoughtBrief));
      // The engine's own summary of its thinking, as the app shows it: two lines, click to expand in place.
      if(item.text){const said=el('div','work-think-text expandable',item.text);said.title=item.text;said.onclick=e=>{e.stopPropagation();said.classList.toggle('expanded');};row.append(said);}
      return row;
    }
    const row=el('li','work-step'),status=item.status||'done';row.dataset.status=status;row.dataset.kind=item.kind;
    if(item.empty===true&&status==='done')row.dataset.empty='1';
    const shownLabel=typeof item.label==='string'&&item.label.trim()?item.label.trim():'';
    row.title=shownLabel||item.detail||'';
    row.setAttribute('aria-label',shownLabel?[shownLabel,copy.stepStates[status]].filter(Boolean).join(' · '):[copy.verbs[item.kind]||copy.verbs.tool,item.detail,copy.stepStates[status]].filter(Boolean).join(' · '));
    const line=el('span','work-line');
    if(shownLabel){
      line.append(el('span','work-text',shownLabel));
    }else{
      line.append(el('span','work-verb',copy.verbs[item.kind]||copy.verbs.tool));
      if(item.detail)line.append(el('span','work-detail',item.detail));
    }
    if(item.times>1)line.append(el('span','work-times','×'+item.times));
    row.append(line);
    // The reason in a person's words: Cindy's code prefix goes, the whole text expands on click.
    const hasError=(status==='failed'||status==='skipped'&&item.error==='REVIEW_REQUIRED'||status==='unknown'&&item.error==='STEP_HALTED')&&item.error;
    if(hasError){const known=item.kind==='close'&&item.error==='USER_WINDOW'?copy.keptTab:Object.hasOwn(copy.stepErrors,item.error)?copy.stepErrors[item.error]:'',said=item.error.replace(/^[A-Z][A-Z0-9_]{2,}:\s*/,''),reason=el('div','work-error',known||(locale==='zh-CN'&&!/[\u3400-\u9fff]/.test(said)?copy.stepFailed:said));if(!known)reason.title=item.error;row.append(reason);}
    if(status==='waiting')row.append(el('div','work-held',copy.stepStates.waiting));
    // It may or may not have happened on the page: said plainly rather than shown as done.
    if(status==='unknown')row.append(el('div','work-unknown',copy.stepStates.unknown));
    if(shownLabel||item.detail||hasError){row.dataset.expandable='1';row.onclick=e=>{if(window.getSelection?.().toString())return;e.stopPropagation();row.toggleAttribute('data-expanded');};}
    return row;
  }
  // The same finished step repeated (a page read again, another wait) shows once with a count, as the app does.
  const sameStep=(a,b,tail)=>a?.type==='step'&&b?.type==='step'&&a.kind===b.kind&&a.detail===b.detail&&(a.label||'')===(b.label||'')&&!!a.empty===!!b.empty&&a.status===b.status&&
    (a.status==='done'||tail&&a.status==='running'&&a.kind==='page');
  function compact(items,tail){const out=[];for(const item of items){const last=out.at(-1);if(sameStep(last,item,tail))last.times=(last.times||1)+1;else out.push({...item});}return out;}
  function workList(items,tail=false){const list=el('ol','work-steps');for(const item of compact(items,tail))list.append(workItem(item));return list;}
  function workGroup(items,{key,label,live=false,time=null,receipt=null}){
    const box=el('details','work'+(live?' live':''));box.open=workOpen.has(key)?workOpen.get(key):false;
    const summary=el('summary'),chevron=el('span','work-chevron');chevron.append(icon('down',12));
    summary.addEventListener('click',event=>{
      if(summary.getAttribute('aria-disabled')==='true')return event.preventDefault();
      workOpen.set(key,!box.open);
    });
    summary.append(el('span','work-glyph'),el('span','work-label',label));
    if(time){
      const note=el('span','activity-note');
      note.hidden=true;
      time.setAttribute('aria-hidden','true');
      summary.append(note);
      if(receipt)summary.append(receipt);
      summary.append(time);
    }
    summary.append(chevron);
    box.append(summary);
    updateWorkItems(box,items);
    return box;
  }
  function updateWorkItems(box,items,draw=true){
    const summary=box.querySelector('summary');
    const hasSteps=items.some(item=>item.type==='step'||item.type==='think');
    summary.tabIndex=hasSteps?0:-1;
    summary.setAttribute('aria-disabled',String(!hasSteps));
    summary.querySelector('.work-chevron').hidden=!hasSteps;
    box.querySelector(':scope > .work-body')?.remove();
    if(hasSteps&&draw){
      const failed=items.filter(item=>item.status==='failed').length;
      const looked=items.filter(item=>item.type==='step'&&LOOKING.has(item.kind)).length,acted=items.filter(item=>item.type==='step'&&!LOOKING.has(item.kind)).length;
      const parts=[copy.workOverview.replace('{{n}}',items.filter(item=>item.type==='step').length+items.filter(item=>item.type==='more').reduce((n,item)=>n+item.count,0))];
      if(looked)parts.push(copy.workLooked.replace('{{n}}',looked));if(acted)parts.push(copy.workActed.replace('{{n}}',acted));
      // As in the app, what went wrong is the part of the overview that stands out.
      const overview=el('div','work-overview',parts.join(' · '));if(failed)overview.append(' · ',el('span','work-overview-failed',copy.workFailed.replace('{{n}}',failed)));
      const body=el('div','work-body');body.append(overview,workList(items));box.append(body);
    }
  }
  // While the run goes on, its latest narration and the last few steps after it stay in view below the
  // folded group, as in the app; the text being written right now is shown as the answer, not here.
  // An engine that rarely narrates (Agy) still says what it is thinking about: its latest summary leads.
  function workTail(list){
    const from=list.findLastIndex(item=>item.type==='text'||item.type==='think'&&item.text);
    const note=from>=0?list[from]:null,after=list.slice(from+1).filter(item=>item.type!=='text'&&!(item.type==='think'&&item.text)).slice(-3);
    if(!note&&!after.length)return null;
    const tail=el('div','work-tail');
    if(note?.type==='think'){const n=el('div','work-note work-note-think expandable',note.text);n.title=note.text;n.onclick=()=>n.classList.toggle('expanded');tail.append(n);}
    else if(note){const n=el('div','work-note');n.append(markdown(note.text));tail.append(n);}
    if(after.length)tail.append(workList(after,true));
    return tail;
  }
  // What the run waits for, answered here like the app's confirmation card. Deny and answers take
  // effect at once; Allow is confirmed once more in Cindy's own window, so a page cannot approve.
  function waitingCard(p){
    const it=p.interaction,box=el('div','waiting card');box.setAttribute('role','group');
    const busy=!!p.answering,done=p.answered===it.ref;
    const title=it.kind==='permission'?(copy.askTitle[it.action]||copy.askTitle.tool).replace('{{tool}}',it.tool||''):it.kind==='question'?copy.questionTitle:it.kind==='plan'?copy.planTitle:(it.title||copy.waitingUser);
    const head=el('div','waiting-head');head.append(icon('help',15),el('span','waiting-text',title));box.append(head);box.setAttribute('aria-label',title);
    if(it.kind==='permission'&&it.subject)box.append(el('div','waiting-subject',it.subject));
    if(it.kind==='permission'&&it.preview)box.append(el('pre','waiting-preview',it.preview));
    if(it.kind==='plan'){box.append(el('pre','waiting-preview',it.plan));if(it.truncated)box.append(el('div','waiting-subject',copy.planCut));}
    const actions=el('div','waiting-actions');
    const button=(label,cls,run)=>{const b=el('button',cls,label);b.type='button';b.disabled=busy||done;b.onclick=run;return b;};
    const answer=value=>{allowing=value.decision==='allow'?it.ref:null;send({type:'answer',chatId:chat.id,ref:it.ref,answer:value});};
    const openInCindy=()=>{setStatus(copy.opening);send({type:'continue',chatId:chat.id});};
    if(it.kind==='question'){
      const picks=it.questions.map(()=>new Set()),texts=it.questions.map(()=>'');
      const numbered=it.questions.length===1&&it.questions[0].options.length<=9;
      const submit=button(copy.submitAnswer,'waiting-action primary',()=>answer({kind:'question',answers:it.questions.map((q,i)=>({choices:[...picks[i]],...(texts[i].trim()?{text:texts[i].trim()}:{})}))}));
      const ready=()=>{submit.disabled=busy||done||it.questions.some((q,i)=>!picks[i].size&&!texts[i].trim());};
      it.questions.forEach((q,i)=>{
        const part=el('div','waiting-question');
        if(q.header)part.append(el('div','waiting-subject',q.header));
        part.append(el('div','waiting-ask',q.question));
        const options=el('div','waiting-options');options.setAttribute('role',q.multiSelect?'group':'radiogroup');
        const own=el('input','waiting-input');own.type='text';own.placeholder=copy.answerPlaceholder;own.setAttribute('aria-label',copy.answerPlaceholder);own.disabled=busy||done;
        for(const o of q.options){
          const b=el('button','waiting-option');b.type='button';b.disabled=busy||done;if(o.description)b.title=o.description;b.dataset.label=o.label;
          // One question numbers its options, as in the app: the number keys pick them.
          if(numbered){const n=String(options.childElementCount+1),k=el('kbd','waiting-num',n);k.setAttribute('aria-hidden','true');b.dataset.num=n;b.setAttribute('aria-keyshortcuts',n);b.append(k);}
          b.append(el('span','waiting-option-label',o.label));b.setAttribute('aria-label',o.label);
          b.setAttribute('role',q.multiSelect?'checkbox':'radio');b.setAttribute('aria-checked','false');
          b.onclick=()=>{
            const had=picks[i].has(o.label);
            // One choice: picking an option replaces any written answer, and the other way round.
            if(!q.multiSelect){picks[i].clear();own.value='';texts[i]='';picks[i].add(o.label);}
            else if(had)picks[i].delete(o.label);else picks[i].add(o.label);
            for(const x of options.children){const on=picks[i].has(x.dataset.label);x.classList.toggle('on',on);x.setAttribute('aria-checked',String(on));}
            ready();
          };
          options.append(b);
        }
        own.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229&&!submit.disabled){e.preventDefault();e.stopPropagation();submit.click();}};
        own.oninput=()=>{texts[i]=own.value;if(!q.multiSelect&&own.value.trim()){picks[i].clear();for(const x of options.children){x.classList.remove('on');x.setAttribute('aria-checked','false');}}ready();};
        part.append(options,own);box.append(part);
      });
      submit.dataset.act='submit';submit.setAttribute('aria-label',copy.submitAnswer);submit.setAttribute('aria-keyshortcuts','Enter');
      {const k=el('kbd','waiting-kbd','Enter');k.setAttribute('aria-hidden','true');submit.replaceChildren(el('span','waiting-label',copy.submitAnswer),k);}
      ready();actions.append(submit);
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
    const decide=(decision,b)=>{b.disabled=true;const model=routeFor(selection),modelName=(selection&&picker.resolveName(selection))||defaultModelName||'';send({type:'approval',chatId:chat.id,id:a.id,decision,question:copy.approvedAsk.replace('{{step}}',step.trim()),...(model?{route:model}:{}),modelName});};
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
  function paintActivity({work,receipt,items},p){
    const label=work.querySelector('.work-label'),note=work.querySelector('.activity-note');
    const phase=activityPhase(p,items);
    const text=phase==='stage'?stageLabel(p):copy[phase];
    const state=phase==='confirm'?'waiting':phase;
    const detail=phase==='reading'&&p.opened?(p.opened===1?copy.openedOne:copy.openedPages.replace('{{n}}',p.opened)):'';
    const acked=['model','accepted','generating'].includes(p.stage);
    if(acked&&!receipt.childElementCount){
      receipt.append(icon('check',12),document.createTextNode(copy.sent));
    }
    receipt.hidden=!acked||items.length>0||!!p.text||!!detail;
    if(work.dataset.state!==state)work.dataset.state=state;
    if(label.textContent!==text){label.textContent=text;label.title=text;}
    if(note.textContent!==detail){note.textContent=detail;note.hidden=!detail;}
  }
  const progressViews=new WeakMap();
  function progressView(p){
    const view=progressViews.get(streamNode);
    if(view)return view;
    const body=el('div','live-body'),time=el('span','elapsed',elapsed(p));
    body.dataset.selectionQuoteBody='';
    const receipt=el('span','activity-receipt');
    receipt.hidden=true;receipt.dataset.chatCopyExclude='';
    const work=workGroup([],{key:'p'+p.id,label:'',live:true,time,receipt});
    const current={work,time,body,receipt,items:[],tail:null,card:null,waitKey:'',writing:false};
    work.addEventListener('toggle',()=>{
      if(work.open&&!work.querySelector('.work-body'))updateWorkItems(work,current.items);
      refreshTail(current);
    });
    streamNode.replaceChildren(work,body);
    progressViews.set(streamNode,current);
    return current;
  }
  function refreshTail(view){
    view.tail?.remove();
    view.tail=view.work.open||view.writing?null:workTail(view.items);
    if(view.tail)view.work.after(view.tail);
  }
  function paintWaiting(view,p){
    const answerable=!!(p.interaction&&features.includes('learning-answer-v1')&&features.includes('webpage-chat-answer-v1'));
    const key=p.waiting?JSON.stringify([answerable,p.interaction,p.answering,p.answered,answerable?null:view.items.findLast(item=>item.type==='step')]):'';
    if(view.waitKey===key)return;
    view.waitKey=key;
    view.card?.remove();view.card=null;
    if(!p.waiting)return;
    const card=answerable?waitingCard(p):waitingNote(view.items.filter(item=>item.type==='step'));
    view.card=card;
    view.body.before(card);
    if(answerable&&p.interaction.kind==='question'){
      const active=document.activeElement,box=$('question'),idle=!active||active===document.body;
      if(focusedAsk!==p.interaction.ref?idle||(active===box&&!box.value):idle){focusedAsk=p.interaction.ref;card.tabIndex=-1;card.focus({preventScroll:true});}
    }
  }
  function paintStream(follow){
    const p=chat?.pending;if(!streamNode||!p)return;const list=$('messages'),atEnd=follow??(list.hidden?stuck:nearEnd(list));
    const all=timelineOf(p),items=p.text&&all.at(-1)?.type==='text'?all.slice(0,-1):all;
    const view=progressView(p),{work,time,body}=view;
    const changed=!sameSnapshot(view.items,items),writing=!!p.text&&activityPhase(p,items)==='writing';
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
    if(p.text)globalThis.CindyMarkdown.update(body,p.text,markdownOptions(chat.id+':live:'+p.id));
    else if(body.childNodes.length){body.classList.remove('md','md-live');body.replaceChildren();}
    if(time!==elapsedNode){
      clearInterval(elapsedTimer);elapsedNode=time;
      const id=p.id;
      const updateClock=()=>{
        const label=elapsed(chat.pending);
        if(time.textContent!==label)time.textContent=label;
        const hidden=Date.now()-chat.pending.started<1000;
        if(time.hidden!==hidden)time.hidden=hidden;
      };
      updateClock();
      elapsedTimer=setInterval(()=>{
        if(!time.isConnected||chat?.pending?.id!==id){clearInterval(elapsedTimer);return;}
        if(document.hidden||list.hidden)return;
        updateClock();
      },1000);
    }
    if(atEnd)list.scrollTop=list.scrollHeight;
    paintToBottom();
  }
  function controls(){
    const busy=!!chat?.pending,text=$('question').value.trim(),full=busy&&(chat?.queue?.length||0)>=5;
    $('stop').hidden=!busy;$('stop').disabled=!!chat?.pending?.stopping;$('send').hidden=busy&&!text;$('send').disabled=!chat||!ready||!text||full;
    if($('send').dataset.glyph!==(busy?'clock':'up')){$('send').dataset.glyph=busy?'clock':'up';$('send').replaceChildren(busy?icon('clock',15,2):icon('up',15,2.25));$('send').title=busy?copy.queueSend:copy.send;$('send').setAttribute('aria-label',$('send').title);}
    $('attach').disabled=!chat||!ready;
    $('new-chat').hidden=!chat?.messages.length&&!busy;$('continue').hidden=!chat?.canContinue;
    $('question').disabled=!chat;
  }

  // ---- Asking ----
  function ask({question,regenerate=false,keepDraft=false}={}){
    if(!chat||!ready||(chat.pending&&regenerate))return false;
    const model=routeFor(selection),modelName=(selection&&picker.resolveName(selection))||defaultModelName||'';
    const chatId=chat.id,go=()=>{
      const posted=send({type:'ask',chatId,question,regenerate,keepDraft,...(model?{route:model}:{}),modelName});
      if(!posted){if(chatId===chat?.id)setStatus(copy.reconnecting,true);return false;}
      if(!regenerate){if(localNote?.chatId===chatId)localNote=null;quoteEdits=quoteEdits.filter(e=>e.chatId!==chatId);}
      return true;
    };
    // A picture still being prepared goes with this question, to the chat it was asked in. If the
    // picture cannot be made, the question is not sent without it: it comes back to the box.
    const imageWork=imageJobs.get(chatId)?.work;
    if(regenerate)return go();
    if(!imageWork){
      if(localNote?.chatId===chatId&&localNote.imageFailed){note(copy.imageNotSent,true);return false;}
      return go();
    }
    if(!keepDraft)flushDraft();
    imageWork.then(ok=>{
      if(ok&&go())return;
      if(chat?.id!==chatId)return;
      if(!ok)note(copy.imageNotSent,true);
      if(keepDraft)return;
      const box=$('question');
      box.value=box.value.trim()?question+'\n'+box.value:question;grow();controls();scheduleDraft();
    });
    return true;
  }
  $('composer').addEventListener('submit',event=>{
    event.preventDefault();const question=$('question').value.trim();
    if(!question||!chat||!ready)return;
    // The queue is full: the question stays in the box rather than being dropped.
    if(chat.pending&&(chat.queue?.length||0)>=5){setStatus(copy.queueFull,true);return;}
    picker.close();menu.close();
    if(!ask({question}))return;
    if(!chat.pending)$('messages').scrollTop=$('messages').scrollHeight;
    clearTimeout(draftTimer);pendingDraft=null;
    $('question').value='';recall=-1;grow();controls();
  });
  let draftTimer=null,pendingDraft=null;
  function flushDraft(){
    clearTimeout(draftTimer);
    if(pendingDraft&&send(pendingDraft))pendingDraft=null;
  }
  function scheduleDraft(){
    if(!chat)return;
    clearTimeout(draftTimer);
    pendingDraft={type:'draft',chatId:chat.id,draft:$('question').value,at:Date.now()};
    draftTimer=setTimeout(flushDraft,250);
  }
  // Typing a question gets the agent ready in Cindy meanwhile, as the app does.
  let warmAsked={chatId:'',at:0};
  function warmUp(){
    if(!chat||!ready||chat.pending||!$('question').value.trim()||$('question').value.trimStart().startsWith('/'))return;
    if(warmAsked.chatId===chat.id&&Date.now()-warmAsked.at<5000)return;
    const model=routeFor(selection);
    if(send({type:'warm',chatId:chat.id,...(model?{route:model}:{})}))warmAsked={chatId:chat.id,at:Date.now()};
  }
  $('question').addEventListener('input',()=>{
    grow();controls();
    if(menu.isOpen&&!slashOpen)menu.close();
    slashMenu();scheduleDraft();warmUp();
  });
  // Enter sends; while an answer is being written it queues the next question. Esc stops.
  $('question').addEventListener('keydown',event=>{
    if(event.isComposing||event.keyCode===229)return;
    if(menu.isOpen&&menu.key(event)){event.preventDefault();event.stopPropagation();return;}
    if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();$('composer').requestSubmit();}
    // Backspace in an empty box takes off the last quote, as deleting a quote in the app's box does.
    else if(event.key==='Backspace'&&!event.metaKey&&!event.ctrlKey&&!event.altKey&&!event.shiftKey&&!$('question').value&&boxQuotes().length){event.preventDefault();removeQuote(boxQuotes().at(-1).id);}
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
    if(event.isComposing||event.keyCode===229||document.querySelector('dialog[open]'))return;
    if(event.key==='Escape'&&tipFor){event.preventDefault();event.stopPropagation();hideTip();return;}
    const digit=/^[1-9]$/.test(event.key);
    if((event.key!=='Enter'&&event.key!=='Escape'&&!digit)||event.repeat||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey)return;
    const card=document.querySelector('.assistant-live .waiting.card')||(event.key==='Escape'&&!chat?.pending?document.querySelector('.approval.card'):null);
    if(!card?.querySelector('[data-act]')||menu.isOpen||picker.isOpen||!$('history-view').hidden||!$('settings-view').hidden)return;
    const target=event.target instanceof Element?event.target:null,inCard=!!target&&card.contains(target);
    const typing=!!target?.closest('input,select,[contenteditable="true"]')||(!!target?.matches('textarea')&&target.value!=='');
    const control=!inCard&&!!target?.closest('button,a[href],summary,[role="button"],[role="option"],[role="menuitem"],[role="checkbox"],[role="radio"],[role="tab"]');
    if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation();
      const deny=card.querySelector('[data-act="deny"]');
      if(!typing&&!control&&deny&&!deny.disabled)deny.click();
      return;
    }
    if(digit){
      if(target?.closest('input,textarea,select,[contenteditable="true"]')||control)return;
      const option=card.querySelector(`.waiting-option[data-num="${event.key}"]`);
      if(option&&!option.disabled){event.preventDefault();event.stopPropagation();option.click();}
      return;
    }
    // Enter on a picked option sends the answer, instead of pressing (and unpicking) that option again.
    const send=card.querySelector('[data-act="submit"]');
    if(target?.matches('.waiting-option')&&send&&!send.disabled){event.preventDefault();event.stopPropagation();send.click();return;}
    if(typing||control||(inCard&&target.closest('button,input,textarea,select')))return;
    const allow=card.querySelector('[data-act="allow"],[data-act="submit"]');
    if(!allow||allow.disabled)return;
    event.preventDefault();event.stopPropagation();allow.click();
  },true);
  document.addEventListener('keydown',event=>{
    if(event.key!=='Escape'||event.isComposing||event.keyCode===229||event.defaultPrevented||event.repeat||
       picker.isOpen||translationPicker?.isOpen||document.querySelector('dialog[open]'))return;
    if(menu.isOpen)menu.close();
    else if(!$('history-view').hidden)hideHistory();
    else if(!$('settings-view').hidden)hideSettings();
    else if(chat?.pending)stop();
    else return;
    event.preventDefault();
  });

  // ---- The list above the box: quick prompts ("/" or the + button) and tabs to add ----
  const menu=globalThis.CindyComposerMenu.create({host:$('menu'),anchor:$('attach'),input:$('question'),onClose:()=>{slashOpen=false;}});
  $('attach').append(icon('plus',17));
  let customPrompts=[];
  const promptStore=chrome.storage?.local;
  async function loadPrompts(){try{const saved=(await promptStore?.get('cindyPrompts'))?.cindyPrompts;customPrompts=(Array.isArray(saved)?saved:[]).filter(p=>p&&typeof p.name==='string'&&typeof p.text==='string').slice(0,30);}catch{}}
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
    const revision=menu.revision;
    const all=await chrome.tabs.query({windowId}).catch(()=>[]),picked=new Set((chat?.tabs||[]).map(t=>t.id));
    if(!menu.isOpen||revision!==menu.revision)return;
    const others=all.filter(t=>t.id!==tab?.id&&pageable(t));
    const toggle=t=>()=>{
      const now=chat.tabs||[],next=picked.has(t.id)?now.filter(o=>o.id!==t.id):[...now,tabInfo(t)].slice(0,3);
      send({type:'tabs',chatId:chat.id,tabs:next.map(o=>({id:o.id,url:o.url,title:o.title,favIconUrl:o.favIconUrl||o.favicon||''}))});menu.close();$('question').focus();
    };
    menu.show({title:copy.addTabs+' · '+copy.tabsLimit,empty:copy.noTabs,items:others.map(t=>({label:t.title||t.url,hint:(()=>{try{return new URL(t.url).hostname;}catch{return '';}})(),checked:picked.has(t.id),disabled:!picked.has(t.id)&&picked.size>=3,
      icon:()=>{if(/^(https?:|data:image\/)/.test(t.favIconUrl||'')){const img=el('img','favicon');img.alt='';img.src=t.favIconUrl;return img;}return icon('window',14);},
      trailing:()=>picked.has(t.id)?icon('check',14):el('span'),run:toggle(t)}))});
  }
  // ---- Pictures: pasted, dropped or picked, made into a JPEG small enough for one question ----
  const imageJobs=new Map();
  const MAX_IMAGES=globalThis.CindyLearning?.maxImages||3;
  async function imageFrom(file){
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
      for(const [edge,quality] of [[1600,.8],[1400,.7],[1100,.6],[900,.5],[700,.5]]){const base64=await encode(edge,quality);if(base64.length<=max)return {base64,thumb};}
    }finally{bitmap.close?.();}
    throw Error('IMAGE_TOO_LARGE');
  }
  // Pictures are made one after another; each goes to the chat it was added in, which the background
  // finds by id even when the panel has moved on. imageWork tells a waiting question whether it worked.
  const note=(text,error=false,imageFailed=false)=>{
    localNote={chatId:chat?.id,text,error,imageFailed};setStatus(text,error);
  };
  function addImages(files){
    if(!files.length||!canAddImage())return;
    const chatId=chat.id,job=imageJobs.get(chatId)||{remaining:0,work:null};
    const room=Math.max(0,MAX_IMAGES-(chat.shots?.length||0)-job.remaining),picked=files.slice(0,room);
    if(localNote?.chatId===chatId){localNote=null;setStatus('');}
    hideHistory();hideSettings();
    if(!picked.length){note(copy.imagesMax);$('question').focus();return;}
    job.remaining+=picked.length;
    const work=(job.work||Promise.resolve(true)).then(async previousOK=>{
      let ok=previousOK;
      for(const file of picked){
        try{
          const image=await imageFrom(file);
          if(!send({type:'image',chatId,image}))ok=false;
        }catch{ok=false;}
        finally{job.remaining--;}
      }
      if(chat?.id===chatId){
        if(!ok)note(copy.imageFailed,true,true);
        else if(files.length>picked.length)note(copy.imagesMax);
      }
      return ok;
    });
    job.work=work;imageJobs.set(chatId,job);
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
    const full=(chat.shots?.length||0)+(imageJobs.get(chat.id)?.remaining||0)>=MAX_IMAGES;
    menu.show({items:[
      ...(canScreenshot()?[{label:copy.screenshot,hint:full?copy.imagesLimit:copy.screenshotHint,disabled:full,icon:()=>icon('camera',14),run:()=>{menu.close();send({type:'capture',chatId:chat.id});$('question').focus();}}]:[]),
      ...(canAddImage()?[{label:copy.addImage,hint:full?copy.imagesLimit:copy.addImageHint,disabled:full,icon:()=>icon('image',14),run:()=>{menu.close();imagePicker.click();}}]:[]),
      {label:copy.addTabs,hint:copy.addTabsHint,icon:()=>icon('window',14),run:()=>{tabsMenu();}},
      {label:copy.prompts,hint:copy.promptsHint,icon:()=>icon('zap',14),run:()=>{menu.show({items:promptItems()});}},
    ]});
    $('question').focus();
  };
  // How the agent works, the same two modes as a task in Cindy: auto-review (steps with consequences are
  // reviewed by Cindy's review model against the user's request, which asks the user when it wants to) or
  // full access (ordinary steps run without asking). Passwords, codes, payments, uploads and leaving the
  // allowed sites always ask. One choice for every chat, kept where the page steps read it; it is not tied
  // to a site, since the agent works on whichever sites the chat was allowed.
  var agentMode='auto';
  function paintAct(){
    const b=$('act');if(!b)return;
    const full=agentMode==='full',mode=full?copy.actFull:copy.actReview;
    b.hidden=false;
    b.replaceChildren(icon(full?'unlock':'sparkle',16));
    b.classList.toggle('auto',full);b.setAttribute('aria-label',copy.actLabel.replace('{{mode}}',mode));b.title=full?copy.actFullHint:copy.actReviewHint;
  }
  // A running answer keeps the permission it started with: the switch applies from the next question.
  async function setAgentMode(next){const was=agentMode;agentMode=next==='full'?'full':'auto';paintAct();if(was!==agentMode&&chat?.pending)setStatus(copy.modeNextTurn);try{await chrome.storage.local.set({cindyAgentMode:agentMode});}catch{}}
  chrome.storage?.local?.get('cindyAgentMode').then(r=>{agentMode=r?.cindyAgentMode==='full'?'full':'auto';paintAct();}).catch(()=>{});
  // Earlier versions chose per site; those choices are not carried over, so every chat starts reviewed.
  chrome.storage?.local?.remove?.(['cindyAgentAuto','cindyAgentAutoSites'])?.catch?.(()=>{});
  chrome.storage?.onChanged?.addListener((changes,area)=>{if(area==='local'&&changes.cindyAgentMode){agentMode=changes.cindyAgentMode.newValue==='full'?'full':'auto';paintAct();}});
  paintAct();
  $('act').addEventListener('mousedown',e=>e.preventDefault());
  $('act').onclick=()=>{
    if(menu.isOpen){menu.close();return;}
    slashOpen=false;
    const full=agentMode==='full',mark=checked=>()=>checked?icon('check',13):el('span');
    menu.show({active:full?1:0,trigger:$('act'),compact:true,items:[
      {label:copy.actReview,hint:copy.actReviewHint,icon:()=>icon('sparkle',17),checked:!full,trailing:mark(!full),run:()=>{menu.close();setAgentMode('auto');$('question').focus();}},
      {label:copy.actFull,hint:copy.actFullHint,icon:()=>icon('unlock',17),checked:full,trailing:mark(full),run:()=>{menu.close();setAgentMode('full');$('question').focus();}},
    ]});
    $('question').focus();
  };
  // The local project a chat runs in: none (the chat goes to Chats in Cindy) or one of the user's projects
  // in Cindy, where its task then shows and works in that folder. Like the mode, the last choice is kept
  // for every chat and read again when a question is sent.
  var project=null,projectList={state:'idle',items:[]};
  function paintProject(){
    const b=$('project'),row=$('project-row');if(!b)return;
    const on=features.includes('webpage-chat-projects-v1');
    b.hidden=!on;if(row)row.hidden=!on;
    const name=project?.label||copy.noProject;
    b.replaceChildren(icon(project?'folder':'chat',14),el('span','project-pill-name',name));
    b.classList.toggle('chosen',!!project);b.setAttribute('aria-label',copy.projectLabel.replace('{{name}}',name));b.title=project?name+'\n'+project.id:name;
  }
  async function setProject(next){
    const was=project?.id||'';project=next?{id:next.id,label:next.label}:null;paintProject();
    if(was!==(project?.id||'')&&chat?.pending)setStatus(copy.projectNextTurn);
    try{await chrome.storage.local.set({cindyProject:project});}catch{}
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
      // A project removed in Cindy is no longer offered: its chats go back to Chats.
      if(project){const found=items.find(p=>p.id===project.id);if(!found)await setProject(null);else if(found.label!==project.label)await setProject(found);}
    }catch(error){projectList={state:'failed',items:[],error:error?.message||'PROJECTS_UNAVAILABLE'};}
  }
  chrome.storage?.local?.get('cindyProject').then(r=>{const p=r?.cindyProject;project=p&&typeof p.id==='string'&&typeof p.label==='string'?{id:p.id,label:p.label}:null;paintProject();}).catch(()=>{});
  chrome.storage?.onChanged?.addListener((changes,area)=>{if(area==='local'&&changes.cindyProject){const p=changes.cindyProject.newValue;project=p&&typeof p.id==='string'?{id:p.id,label:String(p.label||p.id)}:null;paintProject();}});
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
      menu.show({active,trigger:$('project'),compact:true,align:'end',search,keepQuery,items});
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
    for(const [unit,ms] of [['day',864e5],['hour',36e5],['minute',6e4]])if(diff>=ms)return f.format(-Math.floor(diff/ms),unit);return copy.justNow;};
  // The head and search box stay while the list repaints, so typing is not interrupted by live updates.
  let historyItems=[],historyQuery='',historyScope='all';
  const currentHost=()=>{try{return pageable(tab)?new URL(tab.url).hostname.replace(/^www\./,''):'';}catch{return '';}};
  function paintHistory(items=historyItems){
    historyItems=items;
    const view=$('history-view');if(view.hidden)return;
    const site=currentHost();
    if(!site&&historyScope==='site')historyScope='all';
    let body=view.querySelector(':scope > .history-body');
    if(!body){
      view.replaceChildren();
      const head=el('div','settings-head'),back=iconButton('icon-button','back',copy.back,17);back.onclick=hideHistory;head.append(back,el('h2',undefined,copy.history));
      const search=el('input','history-search');search.type='search';search.placeholder=copy.searchChats;search.setAttribute('aria-label',copy.searchChats);search.value=historyQuery;
      search.oninput=()=>{historyQuery=search.value;paintHistory();};
      search.onkeydown=e=>{if(e.key==='Escape'&&!e.isComposing&&e.keyCode!==229&&search.value){e.preventDefault();e.stopPropagation();search.value='';historyQuery='';paintHistory();}};
      const scopeBar=el('div','history-scope');scopeBar.setAttribute('role','tablist');
      for(const [val,label] of [['all',copy.historyAll],['site',copy.historyThisSite]]){
        const b=el('button','history-scope-tab',label);b.type='button';b.dataset.scope=val;b.setAttribute('role','tab');
        b.onclick=()=>{if(historyScope===val)return;historyScope=val;paintHistory();};
        scopeBar.append(b);
      }
      body=el('div','history-body');view.append(head,search,scopeBar,body);
      if(items.length)search.focus();else back.focus();
    }
    const scopeBar=view.querySelector(':scope > .history-scope');
    if(scopeBar){
      scopeBar.hidden=!items.length||!site;
      for(const b of scopeBar.children){
        const on=b.dataset.scope===historyScope;
        b.classList.toggle('active',on);b.setAttribute('aria-selected',String(on));
        if(b.dataset.scope==='site')b.textContent=site?copy.historyThisSite+' · '+site:copy.historyThisSite;
      }
    }
    body.replaceChildren();
    paintUndo(view);
    if(!items.length){view.querySelector('.history-search').hidden=true;body.append(el('p','history-empty',copy.historyEmpty));return;}
    view.querySelector('.history-search').hidden=false;
    if(historyScope==='site'&&site)items=items.filter(item=>(item.site||'').toLowerCase()===site.toLowerCase());
    const q=historyQuery.trim().toLowerCase();
    // A chat is named by what was asked in it: the question the search found, or else the first one.
    const askedIn=item=>(Array.isArray(item.asked)&&item.asked.length?item.asked:[item.preview]).filter(v=>typeof v==='string'&&v);
    const named=item=>(q&&askedIn(item).find(v=>v.toLowerCase().includes(q)))||item.preview||askedIn(item)[0]||item.title;
    if(q)items=items.filter(item=>[item.title,item.site,...askedIn(item)].some(v=>typeof v==='string'&&v.toLowerCase().includes(q)));
    if(!items.length){body.append(el('p','history-empty',!q&&historyScope==='site'?copy.historyNoSiteMatch.replace('{{site}}',site):copy.noChatMatch));return;}
    const list=el('div','history-list');
    const startOfToday=new Date().setHours(0,0,0,0),dayOf=at=>at>=startOfToday?copy.today:at>=startOfToday-864e5?copy.yesterday:copy.earlier;
    let group='';
    for(const item of items){
      const day=dayOf(item.updated);if(day!==group){group=day;list.append(el('div','history-day',day));}
      const row=el('div','history-row'+(item.id===chat?.id?' current':'')+(item.running?' running':''));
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
      open.onclick=()=>{flushDraft();if(tab)send({type:'open',chatId:item.id,tab:tabInfo(tab)});hideHistory();};
      const del=iconButton('icon-button history-delete','trash',copy.deleteChat,15);del.onclick=()=>{send({type:'delete',chatId:item.id});offerUndo(item);};
      row.append(open,del);list.append(row);
    }
    body.append(list);
  }
  // The chat just deleted can be brought back for a few seconds from the top of the list.
  // One live region above the list says what was deleted, so a repaint or a search does not re-announce it.
  let undoable=null,undoTimer=null;
  function paintUndo(view=$('history-view')){
    let bar=view.querySelector(':scope > .history-undo');
    if(!bar){
      bar=el('div','history-undo');bar.setAttribute('role','status');
      const back=el('button','history-undo-button',copy.undo);back.type='button';
      back.onclick=()=>{if(!undoable)return;const id=undoable.id;dropUndo();send({type:'undelete',chatId:id});view.querySelector('.history-search')?.focus();};
      bar.append(el('span','history-undo-text'),back);view.querySelector(':scope > .history-body')?.before(bar);
    }
    bar.hidden=!undoable;bar.querySelector('.history-undo-text').textContent=undoable?copy.deletedChat.replace('{{title}}',()=>undoable.title):'';
    return bar;
  }
  function dropUndo(){clearTimeout(undoTimer);if(!undoable)return;undoable=null;if(!$('history-view').hidden)paintUndo();}
  function offerUndo(item){
    clearTimeout(undoTimer);undoable={id:item.id,title:Array.from(String(item.preview||item.title||'')).slice(0,40).join('')};
    undoTimer=setTimeout(dropUndo,8000);paintUndo().querySelector('.history-undo-button').focus();
  }
  function setPane(name,open){
    $(name+'-view').hidden=!open;
    $(name).setAttribute('aria-pressed',String(open));
    $('messages').hidden=document.querySelector('footer').hidden=open;
    paintBarContext();
    if(name==='history')send({type:'history',open});
    if(!open)$('question').focus({preventScroll:true});
    scheduleSync(!open);
  }
  function showHistory(){
    flushDraft();menu.close();picker.close();hideSettings();
    historyQuery='';historyScope='all';$('history-view').replaceChildren();setPane('history',true);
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
  addEventListener('pagehide',()=>{flushDraft();unwatch();});
  document.addEventListener('visibilitychange',()=>{
    scheduleSync(!document.hidden);
    if(document.hidden){flushDraft();unwatch();reportUpdateIdle();return;}
    reportUpdateIdle();
    send({type:'bubble'});refresh(true).catch(()=>{});
  });
  // A panel Chrome opened for one tab shows that tab only, wherever the tab goes (another window included);
  // an older panel without its tab in the address follows the active tab of its window.
  const ownTab=(()=>{const id=Number(new URLSearchParams(location.search).get('tab'));return Number.isSafeInteger(id)&&id>0?id:null;})();
  async function currentTab(){
    if(ownTab==null)return (await chrome.tabs.query({active:true,windowId}))[0];
    const found=await chrome.tabs.get(ownTab).catch(()=>null);
    if(found&&found.windowId!==windowId)windowId=found.windowId;
    return found||undefined;
  }
  async function refresh(forcePageState=false){
    if(!port)return;
    const generation=++lookup;const next=await currentTab();if(generation!==lookup||!port)return;
    const changed=tab?.id!==next?.id||tab?.url!==next?.url,retitled=!changed&&(tab?.title!==next?.title||tab?.favIconUrl!==next?.favIconUrl);
    tab=next||null;
    if(changed)flushDraft();
    if(changed||retitled||needsWatch)watch();
    if(retitled&&!chat?.messages.length&&!chat?.pending)render();
    // Text already selected on the page when the panel turns to it is offered as the quote.
    if(changed&&(watchedTab!==tab?.id||!pageable(tab)))unwatch();
    if((changed||forcePageState)&&!document.hidden&&pageable(tab)){
      const asked=tab;watchedTab=asked.id;
      chrome.tabs.sendMessage(asked.id,{type:'cindy-page',action:'selection'}).then(r=>{
        if(watchedTab===asked.id&&tab?.url===asked.url&&typeof r?.text==='string')send({type:'selection',tabId:asked.id,text:r.text});
      }).catch(()=>{});
    }
    if(changed)menu.close();
    if(changed&&!$('settings-view').hidden)showSettings().catch(()=>{});
    paintContext();paintBarContext();controls();
  }

  // ---- Model picker ----
  let selection=null,modelData={state:'idle',models:[],favorites:[],recents:[],preferences:'unsupported'},memory={},picker=null;
  let translationSel=null,translationPicker=null,defaultModelName='',followDefault=false,autoPicked=false;
  const store=chrome.storage?.local;
  let modelsPromise=null;
  async function loadModels(){
    if(modelsPromise)return modelsPromise;
    const run=(async()=>{
      if(!configured){
        try{await configure();}
        catch(error){modelData={...modelData,state:'failed',error:error?.message};picker?.refresh();translationPicker?.refresh();return;}
      }
      if(!features.includes('webpage-chat-models-v1')){modelData={...modelData,state:'ready'};picker?.refresh();translationPicker?.refresh();return;}
      if(modelData.state!=='ready'){
        modelData={...modelData,state:'loading'};picker?.refresh();translationPicker?.refresh();
      }
      try{const r=await chrome.runtime.sendMessage({type:'cindy-learning',id:crypto.randomUUID(),request:{op:'models'}});if(!r?.ok)throw Error(r?.error);
        modelData={state:'ready',models:Array.isArray(r.models)?r.models:[],favorites:Array.isArray(r.favorites)?r.favorites:[],recents:Array.isArray(r.recents)?r.recents:[],preferences:r.preferences||'unsupported'};}
      // An older Cindy does not relay the model list yet: say so instead of showing an empty list.
      catch(error){if(modelData.state!=='ready'||error?.message==='INVALID_OPERATION')modelData={...modelData,state:'failed',error:error?.message};}
      picker?.refresh();translationPicker?.refresh();
      if(selection&&modelData.state==='ready'&&!picker.resolveName(selection))setSelection(null,{remember:false});
      if(modelData.state==='ready')pickLastUsed();
      if(modelData.state==='ready'&&features.includes('translation-model-v1'))refreshDefaultModelName();
      if(selection?.favoriteUid&&modelData.preferences==='ok'&&!modelData.favorites.some(f=>f.uid===selection.favoriteUid)){const {favoriteUid,...rest}=selection;setSelection(rest);}
    })().finally(()=>{if(modelsPromise===run)modelsPromise=null;});
    modelsPromise=run;return run;
  }
  // remember:false changes only this panel's choice; a pick by the user is saved ('follow' = the user picked Default).
  function setSelection(next,{remember=true}={}){
    const label=next&&(picker?.resolveName(next)||next.label);
    selection=next?{...next,...(label?{label}:{})}:null;autoPicked=false;
    if(remember){followDefault=!selection;if(store)store.set({sidepanelModel:selection||'follow'}).catch(()=>{});}
    picker?.paintTrigger();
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
  picker=globalThis.CindyModelPicker.create({
    trigger:$('model'),locale:()=>locale,data:()=>modelData,selected:()=>selection,
    select:cfg=>setSelection(cfg),favorite,memory:memoryStore,configure:configureModels,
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
      const version=el('span','extension-version','Feige · v'+manifest.version);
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
    mark();return group;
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
    picker.paintTrigger();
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
      favorite,memory:memoryStore,configure:configureModels,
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
  windowId=(ownTab!=null?(await chrome.tabs.get(ownTab).catch(()=>null))?.windowId:undefined)??(await chrome.windows.getCurrent()).id;
  try{const saved=await store?.get(['sidepanelModel','sidepanelModelMemory']);const c=saved?.sidepanelModel;if(c==='follow')followDefault=true;else if(c&&typeof c==='object'&&typeof c.modelId==='string')selection=c;if(saved?.sidepanelModelMemory&&typeof saved.sidepanelModelMemory==='object')memory=saved.sidepanelModelMemory;}catch{}
  await loadPrompts();connect();labels();await refresh();
  // Like the app's selection quote: once the mouse is let go on text picked in the chat, "Add to chat"
  // shows where it let go, above or below the text, never over the box. It goes with the selection,
  // and on any scroll or resize.
  const quoteBar=el('div','selection-quote'),addButton=el('button','selection-quote-add');addButton.type='button';quoteBar.hidden=true;quoteBar.append(addButton);document.body.append(quoteBar);
  let picked=null;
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
  try{await configure();}catch(error){connectError=error?.message||'CINDY_DISCONNECTED';setStatus(U.error(error.message,locale),true);ready=true;controls();render();}
  if(features.includes('webpage-chat-models-v1'))loadModels();
  $('question').focus();
  // Opened from the page panel's settings button: go straight to settings, in the right language.
  try{const r=await chrome.storage.session?.get('sidepanelView');if(r?.sidepanelView==='settings'){chrome.storage.session.remove('sidepanelView').catch(()=>{});showSettings();}}catch{}
})();
