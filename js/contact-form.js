// Sends any <form data-contact-form> to the Google Apps Script endpoint.
// Adds: form type, the page the visitor came from, and the form page URL.
// Files picked in [data-file-input] are sent as base64 in the "files" parameter (see gas/code.gs).
(function () {
  var GAS_URL = 'https://script.google.com/macros/s/AKfycbz60vxcOiC2MGQWxyGBzV093rX9zkrbsthYv6AHNb84vJCyKgXXzzkUuUJtC60UBeV8/exec';

  // 添付ファイルの決まり（gas/code.gs と合わせる）
  var MAX_FILES = 5;
  var MAX_TOTAL = 10 * 1024 * 1024;
  var SHRINK_OVER = 2 * 1024 * 1024;   // これより大きい写真は、送る前に縮小する
  var SHRINK_SIDE = 2400;
  var FILE_EXT = /\.(pdf|jpe?g|png|heic|dxf|dwg|step|stp|igs|iges|stl)$/i;

  function sizeText(n) {
    return n >= 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB';
  }

  function shrinkPhoto(file) {
    if (!/^image\/(jpeg|png)$/.test(file.type) || file.size <= SHRINK_OVER) return Promise.resolve(file);
    return new Promise(function (resolve) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      function done(result) { URL.revokeObjectURL(url); resolve(result); }
      img.onerror = function () { done(file); };
      img.onload = function () {
        try {
          var scale = Math.min(1, SHRINK_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
          var c = document.createElement('canvas');
          c.width = Math.round(img.naturalWidth * scale);
          c.height = Math.round(img.naturalHeight * scale);
          var ctx = c.getContext('2d');
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, c.width, c.height);
          ctx.drawImage(img, 0, 0, c.width, c.height);
          c.toBlob(function (blob) {
            if (!blob || blob.size >= file.size) return done(file);
            blob.name = file.name.replace(/\.[^.]+$/, '') + '.jpg';
            done(blob);
          }, 'image/jpeg', 0.88);
        } catch (e) { done(file); }
      };
      img.src = url;
    });
  }

  function readBase64(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onerror = function () { reject(fr.error); };
      fr.onload = function () {
        // URLで送るとふくらむ記号（+ /）を、別の記号に置きかえる
        var b64 = String(fr.result).split(',')[1] || '';
        resolve({ name: file.name, data: b64.replace(/\+/g, '-').replace(/\//g, '_') });
      };
      fr.readAsDataURL(file);
    });
  }

  function sourcePage() {
    var ref = document.referrer || '';
    if (!ref) return '（直接アクセス・ブックマークなど）';
    try {
      var u = new URL(ref);
      if (u.origin === location.origin) return u.href;
      return '外部サイト：' + u.href;
    } catch (e) { return ref; }
  }

  document.querySelectorAll('form[data-contact-form]').forEach(function (form) {
    var box = form.closest('[data-form-wrap]') || form.parentNode;
    var success = box.querySelector('[data-form-success]');
    var errBox = form.querySelector('[data-form-error]');
    var btn = form.querySelector('button[type="submit"]');
    var src = sourcePage();

    // キャンペーンページ（?from=monitor）から来たときは、内容欄に下書きを入れておく
    var msg = form.querySelector('textarea[name="message"]');
    if (msg && !msg.value && /[?&]from=monitor\b/.test(location.search)) {
      msg.value = '事例づくりモニターについて相談したいです。\n希望のプラン：\n今のホームページ：ある／ない';
    }

    // 図面・写真の添付（選び直しても、前に選んだものは残す）
    var picker = form.querySelector('[data-file-input]');
    var listEl = form.querySelector('[data-file-list]');
    var picked = [];
    var preparing = 0;

    function totalSize(arr) { return arr.reduce(function (n, f) { return n + f.size; }, 0); }

    function drawFiles() {
      listEl.textContent = '';
      picked.forEach(function (file) {
        var li = document.createElement('li');
        var name = document.createElement('span');
        var del = document.createElement('button');
        name.textContent = file.name + '（' + sizeText(file.size) + '）';
        del.type = 'button';
        del.textContent = '取り消す';
        del.setAttribute('aria-label', file.name + ' を取り消す');
        del.addEventListener('click', function () {
          picked.splice(picked.indexOf(file), 1);
          errBox.classList.add('hidden');
          drawFiles();
        });
        li.appendChild(name);
        li.appendChild(del);
        listEl.appendChild(li);
      });
    }

    if (picker && listEl) {
      picker.addEventListener('change', function () {
        var chosen = Array.prototype.slice.call(picker.files);
        picker.value = '';
        errBox.classList.add('hidden');
        preparing++;
        Promise.all(chosen.map(shrinkPhoto)).then(function (files) {
          var problems = [];
          files.forEach(function (file) {
            if (!FILE_EXT.test(file.name)) problems.push('「' + file.name + '」は添付できない種類のファイルです。');
            else if (!file.size) problems.push('「' + file.name + '」は中身が空のため、添付できません。');
            else if (picked.length >= MAX_FILES) problems.push('「' + file.name + '」は添付できませんでした。添付は' + MAX_FILES + '個までです。');
            else if (totalSize(picked) + file.size > MAX_TOTAL) problems.push('「' + file.name + '」を加えると、合計10MBを超えます。');
            else picked.push(file);
          });
          drawFiles();
          if (problems.length) showError(problems.join(' ') + ' メールでもお送りいただけます。');
        }).then(function () { preparing--; }, function () { preparing--; });
      });
    }

    function showError(msg, el) {
      errBox.textContent = msg;
      errBox.classList.remove('hidden');
      if (el && el.focus) el.focus();
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      errBox.classList.add('hidden');
      if (preparing) return showError('添付ファイルを準備しています。少し待ってから、もう一度送信してください。');

      // required checks (text/select/textarea + radio/checkbox groups)
      var groups = {};
      var fields = form.querySelectorAll('[name]');
      for (var i = 0; i < fields.length; i++) {
        var el = fields[i];
        if (el.name === 'website') continue;
        if (el.type === 'radio' || el.type === 'checkbox') {
          if (el.hasAttribute('required')) groups[el.name] = el;
          continue;
        }
        if (el.hasAttribute('required') && !el.value.trim()) {
          return showError('「' + (el.dataset.label || '必須項目') + '」を入力してください。', el);
        }
        if (el.type === 'email' && el.value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(el.value.trim())) {
          return showError('メールアドレスの形式をご確認ください。', el);
        }
      }
      for (var name in groups) {
        if (!form.querySelector('[name="' + name + '"]:checked')) {
          return showError('「' + (groups[name].dataset.label || '選択項目') + '」を選んでください。', groups[name]);
        }
      }

      // collect values in form order, with Japanese labels
      var data = new FormData(form);
      var seen = {}, list = [], flat = {};
      for (var j = 0; j < fields.length; j++) {
        var f = fields[j];
        if (seen[f.name] || f.name === 'website') continue;
        seen[f.name] = true;
        var val = data.getAll(f.name).join('、');
        flat[f.name] = val;
        var labelEl = form.querySelector('[name="' + f.name + '"][data-label]');
        list.push([labelEl ? labelEl.dataset.label : f.name, val]);
      }

      if (picked.length) {
        list.push(['添付ファイル', picked.map(function (f) { return f.name + '（' + sizeText(f.size) + '）'; }).join('\n')]);
      }

      var payload = {
        formType: form.dataset.contactForm,
        name: flat.name || '',
        email: flat.email || '',
        fields: list,
        sourceUrl: src,
        pageUrl: location.href,
        hp: data.get('website') || ''
      };
      var params = new URLSearchParams(flat);   // old format, kept so the current script still works
      params.set('payload', JSON.stringify(payload));

      btn.disabled = true;
      var label = btn.querySelector('[data-btn-text]');
      if (label) label.textContent = picked.length ? 'ファイルを送信中…' : '送信中…';

      Promise.all(picked.map(readBase64))
        .then(function (files) {
          if (files.length) params.set('files', JSON.stringify(files));
          return fetch(GAS_URL, { method: 'POST', mode: 'no-cors', body: params });
        })
        .then(function () {
          form.classList.add('hidden');
          if (success) success.classList.remove('hidden');
          window.scrollTo({ top: box.getBoundingClientRect().top + window.scrollY - 100, behavior: 'smooth' });
        })
        .catch(function () {
          showError(form.dataset.contactForm === 'web'
            ? '送信できませんでした。お手数ですが、時間をおいてもう一度お試しください。'
            : '送信できませんでした。お手数ですが、お電話（044-333-8412）かメールでご連絡ください。');
          btn.disabled = false;
          if (label) label.textContent = '送信する';
        });
    });
  });
})();
