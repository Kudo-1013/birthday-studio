(() => {
  'use strict';

  const serif = 'Georgia, "Times New Roman", "Songti SC", SimSun, serif';
  const hand = 'KaiTi, STKaiti, "Kaiti SC", "Songti SC", serif';
  function image(src) {
    return new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = reject;
      im.src = src;
    });
  }

  // Only public site paths belong on the card. Never copy a session or unlock URL.
  function publicLink(raw) {
    try {
      const url = new URL(raw);
      if (/^https?:$/.test(url.protocol) && /^\/p\/[a-z0-9_-]{1,40}$/.test(url.pathname)) {
        return url.origin + url.pathname;
      }
    } catch { /* demo or unpublished */ }
    return '';
  }

  async function paint({letter, config, recipient, sender, wishes, link, qr}) {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 1600;
    const c = canvas.getContext('2d');
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const theme = config.customTheme ? config.customColors : window.BIRTHDAY_SCHEMA?.THEME_PRESETS[config.theme]?.vars;
    const ink = letter ? '#204c54' : '#55303a';
    const accent = letter ? '#b24236' : window.BIRTHDAY_SCHEMA.readableColor('#fff9ed', theme?.['--rose'] || '#a53650');
    const paper = letter ? '#fff6df' : '#fff9ed';
    const gold = '#da9942';
    const rect = (x,y,w,h,color) => {
      c.fillStyle = color;
      c.fillRect(x,y,w,h);
    };
    function type(text,x,y,font,color,max = 960) {
      c.fillStyle = color;
      c.font = font;
      c.fillText(text,x,y,max);
    }
    function stroke(path,color,width = 3,dash = []) {
      c.save();
      c.setLineDash(dash);
      c.lineWidth = width;
      c.strokeStyle = color;
      c.stroke(new Path2D(path));
      c.restore();
    }
    function star(x,y,r,color) {
      c.save();
      c.translate(x,y);
      c.scale(r,r);
      c.fillStyle = color;
      c.fill(new Path2D('M0 -1 Q.1 -.1 .8 0 Q.1 .1 0 1 Q-.1 .1 -.8 0 Q-.1 -.1 0 -1'));
      c.restore();
    }
    function sticker(img,x,y,w,h,angle) {
      c.save();
      c.translate(x,y);
      c.rotate(angle);
      c.shadowColor = '#49231633';
      c.shadowOffsetY = 9;
      c.shadowBlur = 14;
      c.drawImage(img,-w/2,-h/2,w,h);
      c.restore();
    }

    rect(0,0,1200,1600,paper);
    if (letter) {
      for (let x=-1600;x<1200;x+=104) {
        stroke('M'+x+' 1600l1600 -1600',ink,28);
        stroke('M'+(x+52)+' 1600l1600 -1600',accent,28);
      }
      rect(32,32,1136,1536,paper);
      for(let x=58;x<1150;x+=32) rect(x,54,1,1492,'#29595a19');
      for(let y=54;y<1550;y+=32) rect(58,y,1088,1,'#29595a19');
      stroke('M56 54h1088v1492H56Z',ink,2);
      type('P O S T   C A R D     /     岁 岁 信 笺',600,148,'600 30px '+serif,ink);
      type('Happy Birthday',600,305,'italic bold 136px '+serif,accent);
      const [map,plane,starArt] = await Promise.all(['travel-map/world','travel-map/plane','birthday-stickers/starFelt']
        .map(file=>image('/assets/'+file+'.webp')));
      sticker(map,556,645,652,395,-.085);
      c.save();
      c.translate(409,448);
      c.rotate(-.18);
      rect(-100,-24,200,48,'#eebf77cc');
      c.restore();
      stroke('M140 725Q240 746 345 636C470 500 482 716 355 691Q315 678 596 594','#fffadd',7,[15,12]);
      sticker(plane,720,590,462,218,-.23);
      sticker(starArt,247,477,109,106,-.19);
      c.save();
      c.translate(914,786);
      c.rotate(.17);
      c.fillStyle = '#ffebcc';
      c.beginPath(); c.arc(0,0,108,0,Math.PI*2); c.fill();
      for (const r of [98,87]) {
        c.beginPath(); c.arc(0,0,r,0,Math.PI*2);
        c.lineWidth = r === 98 ? 5 : 2;
        c.strokeStyle = accent; c.stroke();
      }
      type('A G E',0,-43,'bold 22px '+serif,accent);
      type(String(config.age),0,12,'bold 78px '+serif,accent,133);
      type('✦   ✦   ✦',0,60,'19px '+serif,accent);
      c.restore();
    } else {
      c.globalAlpha = .22;
      for(let i=0;i<1600;i+=64) {
        rect(i,0,32,1600,accent);
        rect(0,i,1200,32,accent);
      }
      c.globalAlpha = 1;
      rect(74,74,1052,1452,paper);
      c.fillStyle = paper;
      function scallop(x,y) {
        c.beginPath(); c.arc(x,y,32,0,Math.PI*2); c.fill();
      }
      for(let x=80;x<=1120;x+=52) {scallop(x,80);scallop(x,1520);}
      for(let y=80;y<=1520;y+=48) {scallop(80,y);scallop(1120,y);}
      stroke('M84 84h1032v1432H84Z',accent,2,[9,9]);
      type('M A K E   A   W I S H',600,168,'bold 30px '+serif,accent);
      type('Happy Birthday',600,302,'italic bold 136px '+serif,accent,948);
      const [cake,balloons] = await Promise.all(['party-cake','party-balloons'].map(file=>image('/assets/'+file+'.svg')));
      sticker(balloons,300,593,277,277,-.27);
      c.save(); c.translate(1200,0); c.scale(-1,1);
      sticker(balloons,300,593,277,277,-.27);
      c.restore();
      sticker(cake,600,640,496,510,0);
      for (const [x,y,r] of [[180,410,43],[269,812,38],[421,447,24],[983,441,36],[944,821,44],[781,408,24]]) {
        star(x,y,r,gold);
        star(x+36,y-24,13,accent);
      }
    }

    // Fit the entire configured greeting, including two 60-character party lines.
    type('致  '+(recipient === '你' ? '亲爱的你' : recipient),600,963,'bold 57px '+hand,ink,895);
    let size=50, lines;
    do {
      c.font = size+'px '+hand;
      lines = [];
      for (const text of wishes) {
        let line = '';
        const glyphs = Array.from(text);
        for (let i=0; i<glyphs.length; i++) {
          const ch = glyphs[i];
          // Keep punctuation with the preceding character.
          const next = glyphs[i+1];
          const tail = next && /[，。！？、；：….,!?]/.test(next) ? next : '';
          if (line && c.measureText(line+ch+tail).width > 908) {
            lines.push(line);
            line = '';
          }
          line += ch;
        }
        if (line) lines.push(line);
      }
      if (lines.length*size*1.32 <= 205 && (size <= 42 || !lines.some(line => Array.from(line).length <= 2))) break;
      size -= 2;
    } while (size > 20);
    lines.forEach((line,i)=>type(line,600,1110+(i-(lines.length-1)/2)*size*1.32,size+'px '+hand,ink));
    const signature = sender ? '——  '+sender : '♡  生日快乐  ♡';
    const sigSize = Math.min(46, 900/Array.from(signature).length);
    type(signature,600,1250,'bold '+sigSize+'px '+hand,accent,900);
    stroke('M146 1300H1054',accent,2,[8,9]);
    if (link) {
      const code = qr?.startsWith('data:image/png;base64,') ? await image(qr).catch(()=>null) : null;
      const x = code ? 491 : 600;
      if (code) {
        c.imageSmoothingEnabled = false;
        rect(849,1312,192,192,'white');
        c.drawImage(code,853,1316,184,184);
      }
      type(code ? '扫码重温这一天' : '你的专属生日网址',x,1366,'bold 34px '+hand,accent);
      const available = code ? 682 : 916;
      c.font = '28px Arial';
      const parts = c.measureText(link).width > available ? link.replace('/p/','\n/p/').split('\n') : [link];
      parts.forEach((part,i)=>type(part,x,1438+(i-(parts.length-1)/2)*35,'28px Arial',ink,available));
    } else {
      star(292,1404,25,gold);
      star(908,1404,25,gold);
      type(letter ? 'With love, always' : 'A wish just for you',600,1409,'italic 54px '+serif,accent,515);
    }
    return canvas.toDataURL('image/png');
  }

  function open(template, config, site = {}, guest) {
    const letter = template === 'letter';
    const recipient = (guest || (letter ? config.bp?.a : config.recipient) || '').trim() || '亲爱的你';
    const raw = (letter ? config.bp?.b : config.sender) || '';
    const sender = raw.trim() === '[你的署名]' ? '' : raw.trim();
    const greeting = letter ? [config.card] : [config.cardWishLine1, config.cardWishLine2];
    const wishes = greeting.map(s=>(s || '').replace(/\s+/g,' ').trim()).filter(Boolean);
    if (!wishes.length) wishes.push('愿你岁岁常欢愉，万事皆胜意。');
    const link = publicLink(site.publishedUrl);
    const dialog = document.createElement('dialog');
    dialog.className = 'keepsake';
    dialog.setAttribute('aria-label','专属生日卡');
    dialog.innerHTML = [
      '<div class="ks-head"><strong>专属生日卡</strong><button type="button" aria-label="关闭">×</button></div>',
      '<img alt="生日卡预览" hidden>',
      '<label><input type="checkbox">在卡片上印专属网址和二维码</label>',
      '<div role="status"></div>',
      '<a download>保存高清图片</a>'
    ].join('');
    document.body.append(dialog);
    const preview = dialog.querySelector('img');
    const toggle = dialog.querySelector('input');
    const status = dialog.querySelector('[role=status]');
    const download = dialog.querySelector('a');
    download.download = recipient.replace(/[\\/:*?"<>|]/g,'') + '-生日快乐.png';
    toggle.parentElement.hidden = !link;
    toggle.checked = !!link && !(site.protected || config.access?.passcodeEnabled);
    let revision = 0;
    async function refresh() {
      const version = ++revision;
      preview.hidden = true;
      download.removeAttribute('href');
      status.textContent = '正在制作生日卡…';
      try {
        const src = await paint({letter, config, recipient, sender, wishes,
          link: toggle.checked ? link : '', qr: site.qrDataUrl});
        if (revision !== version || !dialog.open) return;
        preview.src = src;
        preview.hidden = false;
        download.href = src;
        status.textContent = toggle.checked
          ? '看到图片的人可获得访问链接，原有访问限制仍生效。手机可长按图片保存。'
          : (link ? '这张卡不含访问链接，可长按图片保存。' : '发布后可加上专属网址和二维码。手机可长按图片保存。');
      } catch {
        if (revision === version) status.textContent = '图片加载失败，请检查网络后重新打开。';
      }
    }
    toggle.addEventListener('change', refresh);
    dialog.querySelector('button').onclick = () => dialog.close();
    dialog.addEventListener('close', () => dialog.remove(), {once:true});
    dialog.showModal();
    refresh();
  }
  window.BirthdayCard = {open};
})();
