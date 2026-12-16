// ════════════════════════════════════════════════════════════════════
// ROAD TO IIM — APPS SCRIPT v10.7.1 (analytics-grade collection)
//
// CHANGES FROM v10.6 (16 Dec 2026):
//   - doPost(): three extra columns after the canonical 16 —
//       17 "Submission ID"  client-generated id (idempotency key; a retry
//                           with the same id is acknowledged, not re-appended)
//       18 "Time Secs"      time taken normalised to integer seconds on the
//                           server (mm:ss, hh:mm:ss, "N mins", raw seconds)
//       19 "Client TS"      the client's ISO timestamp, as text
//       20 "First Answers"  JSON array of each question's FIRST answer
//                           (enables changed-answer analysis)
//     Columns 1–16 are byte-for-byte unchanged, so parseRow / tracker /
//     dashboard keep working.
//   - writeToTab(): Batch and PIN cells are forced to TEXT before the value
//     lands, so "28E110" can no longer become 2.8E+111.
//   - doGet(): new admin routes
//       action=getAnalytics  → every All Responses row (parseRow + tsIso,
//                              timeSecs, submissionId, firstAnswers)
//       action=getUsage      → Usage_Log rows (tsIso, type, page, pin, sid)
//     Both require an ADMIN PIN; JSONP via &callback=.
//   - handlePing(): logs optional sid (session id) and ref columns.
//
// CHANGES FROM v10.5:
//   - doGet(): new routes  action=ping  and  action=getStudentData
//   - NEW section at end of file: handlePing + handleGetStudentData
//     → pings log to Usage_Log tab (auto-created on first ping)
//     → getStudentData powers dashboard.html (digit-normalized PIN
//       match via profNormPin_, admin PINs excluded, JSONP supported)
//   - ALL v10.5 logic (Go Getters, profile, Aeon, RLS, leaderboards,
//     server timestamps) unchanged
//
// DEPLOY: Deploy → Manage deployments → pencil → New version.
// NEVER "New deployment" (it mints a new URL).
// ════════════════════════════════════════════════════════════════════

var ADMIN_PINS = [
  'IMS1111111111',
  'IMS2222222222',
  'IMS3333333333',
  'IMS4444444444',
  'IMS5555555555'
];

var AEON_DAILY_CAP = 50;

// ── doPost ──────────────────────────────────────────────────────────
function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents);

    if (data.type === "selfStudy")    { return handleSelfStudy(data); }
    if (data.type === "rls")          { return handleRLS(data); }
    if (data.type === "aeon")         { return handleAeonLog(data); }
    if (data.type === "aeonCondense") { return handleAeonCondense(data); }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var batchName = (data.batch || 'Unknown').toString().trim();

    var row = [
      new Date(),   // v10.4: SERVER timestamp as a real Date. Client strings
                    // like "01/07/2026, ..." were being mis-parsed by Sheets
                    // as mm/dd, corrupting every submission on days 1–12.
      data.testName       || '',
      data.name           || '',
      data.pin            || '',
      batchName,
      data.score          || 0,
      data.correct        || 0,
      data.wrong          || 0,
      data.skipped        || 0,
      data.maxMarks       || 180,
      data.timeTaken      || '',
      JSON.stringify(data.sectionErrors    || {}),
      JSON.stringify(data.wrongQuestions   || []),
      JSON.stringify(data.studentAnswers   || []),
      JSON.stringify(data.questionTimes    || []),
      JSON.stringify(data.topicErrors      || {}),       // ← v9: field 16
      // ── v10.7 analytics columns (17–20) ──
      (data.submissionId || '').toString().slice(0, 64),
      timeToSeconds_(data.timeTaken, data.timeSecs),
      (data.clientTs || '').toString().slice(0, 40),
      JSON.stringify(data.firstAnswers || [])
    ];

    var headers = [
      "Timestamp","Test","Name","IMS PIN","Batch",
      "Score","Correct","Wrong","Skipped","Max Marks","Time Taken",
      "Section Errors","Wrong Questions","Student Answers","Question Times","Topic Errors",
      "Submission ID","Time Secs","Client TS","First Answers"
    ];

    // v10.7 idempotency: a retried submission with the same id is acknowledged once
    var sid = row[16];
    if (sid) {
      var cache = CacheService.getScriptCache();
      if (cache.get('sid:' + sid)) {
        return ContentService.createTextOutput(JSON.stringify({ status: "success", duplicate: true }))
          .setMimeType(ContentService.MimeType.JSON);
      }
      cache.put('sid:' + sid, '1', 21600);
    }

    writeToTab(ss, "All Responses", headers, row);
    writeToTab(ss, batchName, headers, row);

    return ContentService
      .createTextOutput(JSON.stringify({ status: "success" }))
      .setMimeType(ContentService.MimeType.JSON);

  } catch(err) {
    return ContentService
      .createTextOutput(JSON.stringify({ status: "error", message: err.toString() }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

// ── handleAeonLog (v7) ───────────────────────────────────────────────
function handleAeonLog(data) {
  try {
    var ss      = SpreadsheetApp.getActiveSpreadsheet();
    var tabName = "Essays";
    var sheet   = ss.getSheetByName(tabName);

    if (!sheet) {
      sheet = ss.insertSheet(tabName);
      sheet.appendRow(["Timestamp", "IMS PIN", "Aeon URL"]);
      sheet.getRange(1, 1, 1, 3).setFontWeight("bold");
      sheet.setFrozenRows(1);
      sheet.setColumnWidth(1, 160);
      sheet.setColumnWidth(2, 140);
      sheet.setColumnWidth(3, 500);
    }

    sheet.appendRow([
      data.timestamp || new Date().toLocaleString(),
      (data.pin      || '').toString().trim().toUpperCase(),
      data.url       || ''
    ]);

    return ContentService
      .createTextOutput(JSON.stringify({ status: "ok", tab: tabName }))
      .setMimeType(ContentService.MimeType.JSON);

  } catch(err) {
    return ContentService
      .createTextOutput(JSON.stringify({ status: "error", message: err.toString() }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

// ── handleAeonCondense (v8) ──────────────────────────────────────────
function handleAeonCondense(data) {
  try {
    var pin = (data.pin || '').toString().trim().toUpperCase();
    var url = (data.url || '').toString().trim();

    if (!pin || !url) {
      return jsonOut({ status: "error", message: "pin and url required" });
    }

    // ── Step 1: Fetch the Aeon article ──────────────────────────────
    var articleText = '';
    try {
      var fetchOptions = {
        method: 'get',
        muteHttpExceptions: true,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; Road-to-IIM/1.0)',
          'Accept': 'text/html,application/xhtml+xml'
        }
      };
      var articleResponse = UrlFetchApp.fetch(url, fetchOptions);
      var html = articleResponse.getContentText();

      html = html.replace(/<script[\s\S]*?<\/script>/gi, ' ');
      html = html.replace(/<style[\s\S]*?<\/style>/gi, ' ');
      html = html.replace(/<[^>]+>/g, ' ');
      html = html.replace(/&nbsp;/g, ' ');
      html = html.replace(/&amp;/g, '&');
      html = html.replace(/&lt;/g, '<');
      html = html.replace(/&gt;/g, '>');
      html = html.replace(/&quot;/g, '"');
      html = html.replace(/&#39;/g, "'");
      html = html.replace(/&mdash;/g, '—');
      html = html.replace(/&rsquo;/g, "'");
      html = html.replace(/&lsquo;/g, "'");
      html = html.replace(/&rdquo;/g, '"');
      html = html.replace(/&ldquo;/g, '"');
      articleText = html.replace(/\s+/g, ' ').trim();

      if (articleText.length > 6000) {
        articleText = articleText.substring(0, 6000);
      }

    } catch(fetchErr) {
      return jsonOut({ status: "error", message: "Could not fetch the Aeon article. Check the URL and try again." });
    }

    if (!articleText || articleText.length < 200) {
      return jsonOut({ status: "error", message: "Article content could not be extracted. The page may be unavailable." });
    }

    // ── Step 2: Call Claude API ──────────────────────────────────────
    var apiKey = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
    if (!apiKey) {
      return jsonOut({ status: "error", message: "API key not configured. Contact Sahil Sir." });
    }

    var prompt = "You are given the raw text of an Aeon essay. Write a condensed version of approximately 500 words.\n\n" +
      "Rules:\n" +
      "- Preserve the essay's core argument and thesis exactly\n" +
      "- Maintain the logical flow and progression of ideas\n" +
      "- Keep the author's key examples if the argument depends on them\n" +
      "- Preserve important transitions (however, therefore, crucially, etc.)\n" +
      "- Do NOT add your own commentary or analysis\n" +
      "- Do NOT change the author's position or conclusions\n" +
      "- Begin with the essay's central claim or question\n" +
      "- End where the essay ends, with the same conclusion\n" +
      "- Output format: plain prose only, no bullet points, no headings\n\n" +
      "Essay text:\n\n" + articleText;

    var claudePayload = {
      model: 'claude-sonnet-4-6',
      max_tokens: 1000,
      messages: [{ role: 'user', content: prompt }]
    };

    var claudeOptions = {
      method: 'post',
      contentType: 'application/json',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      payload: JSON.stringify(claudePayload),
      muteHttpExceptions: true
    };

    var claudeResponse = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', claudeOptions);
    var claudeData = JSON.parse(claudeResponse.getContentText());

    if (!claudeData.content || claudeData.content.length === 0) {
      return jsonOut({ status: "error", message: "Claude did not return a response. Please try again." });
    }

    var condensed = claudeData.content
      .filter(function(b) { return b.type === 'text'; })
      .map(function(b) { return b.text; })
      .join('\n\n')
      .trim();

    if (!condensed) {
      return jsonOut({ status: "error", message: "Condensation failed. Please try again." });
    }

    // ── Step 3: Log to Essays tab ────────────────────────────────────
    var ss      = SpreadsheetApp.getActiveSpreadsheet();
    var tabName = "Essays";
    var sheet   = ss.getSheetByName(tabName);

    if (!sheet) {
      sheet = ss.insertSheet(tabName);
      sheet.appendRow(["Timestamp", "IMS PIN", "Aeon URL"]);
      sheet.getRange(1, 1, 1, 3).setFontWeight("bold");
      sheet.setFrozenRows(1);
      sheet.setColumnWidth(1, 160);
      sheet.setColumnWidth(2, 140);
      sheet.setColumnWidth(3, 500);
    }

    sheet.appendRow([
      data.timestamp || new Date().toLocaleString(),
      pin,
      url
    ]);

    return jsonOut({ status: "ok", condensed: condensed });

  } catch(err) {
    return jsonOut({ status: "error", message: err.toString() });
  }
}

// ── doGet ────────────────────────────────────────────────────────────
function doGet(e) {
  try {
    // v10.6: usage pings + dashboard data (index/test pages send ?action=...)
    var action = ((e.parameter.action || '') + '').trim().toLowerCase();
    if (action === 'ping')           { return handlePing(e); }
    if (action === 'getstudentdata') { return handleGetStudentData(e); }
    if (action === 'getanalytics')   { return handleGetAnalytics(e); }   // ← v10.7
    if (action === 'getusage')       { return handleGetUsage(e); }       // ← v10.7

    var mode = ((e.parameter.mode || '') + '').trim().toLowerCase();

    if (mode === 'rls')          { return handleRLSGet(e); }
    if (mode === 'mytopics')     { return handleMyTopics(e); }
    if (mode === 'fastesttimes') { return handleFastestTimes(e); }
    if (mode === 'aeoncheck')    { return handleAeonCheck(e); }
    if (mode === 'aeoncondense') { return handleAeonCondenseGet(e); }
    if (mode === 'profile')      { return handleProfile(e); }          // ← v10
    if (mode === 'gogetter')     { return handleGoGetterCheck(e); }    // ← v10.5

    var pin   = (e.parameter.pin   || '').trim().toUpperCase();
    var name  = (e.parameter.name  || '').trim().toLowerCase();
    var batch = (e.parameter.batch || '').trim();

    if ((!pin && !name) || !batch) {
      return jsonOut({ status: "error", message: "pin (or name) and batch required" });
    }

    var ss    = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName("All Responses");
    if (!sheet) {
      return jsonOut({ status: "error", message: "All Responses tab not found" });
    }

    // ── ADMIN PATH ────────────────────────────────────────────────
    if (ADMIN_PINS.indexOf(pin) !== -1 && batch === 'Admin') {
      var allData    = sheet.getDataRange().getValues();
      var allResults = [];
      for (var i = 1; i < allData.length; i++) {
        var entry = parseRow(allData[i]);
        if (entry) allResults.push(entry);
      }
      allResults.sort(function(a, b) { return a.test - b.test; });
      return jsonOut({ status: "success", isAdmin: true, data: allResults });
    }

    // ── STUDENT PATH ──────────────────────────────────────────────
    var data    = sheet.getDataRange().getValues();
    var results = [];
    for (var i = 1; i < data.length; i++) {
      var row      = data[i];
      var rowPin   = (row[3] || '').toString().trim().toUpperCase();
      var rowName  = (row[2] || '').toString().trim().toLowerCase();
      var rowBatch = (row[4] || '').toString().trim();
      if (ADMIN_PINS.indexOf(rowPin) !== -1) continue;
      var pinMatch  = pin  && rowPin  === pin;
      var nameMatch = name && rowName === name && rowBatch === batch;
      if (pinMatch || nameMatch) {
        var entry = parseRow(row);
        if (entry) results.push(entry);
      }
    }
    results.sort(function(a, b) { return a.test - b.test; });
    return jsonOut({ status: "success", isAdmin: false, data: results });

  } catch(err) {
    return jsonOut({ status: "error", message: err.toString() });
  }
}

// ── handleAeonCondenseGet (v8) ───────────────────────────────────────
function handleAeonCondenseGet(e) {
  try {
    var pin       = (e.parameter.pin       || '').toString().trim().toUpperCase();
    var url       = (e.parameter.url       || '').toString().trim();
    var timestamp = (e.parameter.timestamp || new Date().toLocaleString()).toString();

    if (!pin || !url) {
      return jsonpOut(e, { status: 'error', message: 'pin and url required' });
    }

    var apiKey = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
    if (!apiKey) {
      return jsonpOut(e, { status: 'error', message: 'API key not configured. Contact Sahil Sir.' });
    }

    var prompt = 'Please fetch and read the Aeon essay at this URL: ' + url + '\n\n' +
      'Then write a condensed version of approximately 500 words.\n\n' +
      'Rules:\n' +
      '- Preserve the essay\'s core argument and thesis exactly\n' +
      '- Maintain the logical flow and progression of ideas\n' +
      '- Keep the author\'s key examples if the argument depends on them\n' +
      '- Preserve important transitions (however, therefore, crucially, etc.)\n' +
      '- Do NOT add your own commentary or analysis\n' +
      '- Do NOT change the author\'s position or conclusions\n' +
      '- Begin with the essay\'s central claim or question\n' +
      '- End where the essay ends, with the same conclusion\n' +
      '- Output format: plain prose only, no bullet points, no headings\n\n' +
      'Output the condensed essay text only. Nothing else.';

    var claudePayload = {
      model: 'claude-sonnet-4-6',
      max_tokens: 1000,
      tools: [{ type: 'web_search_20250305', name: 'web_search' }],
      messages: [{ role: 'user', content: prompt }]
    };

    var claudeOptions = {
      method: 'post',
      contentType: 'application/json',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      payload: JSON.stringify(claudePayload),
      muteHttpExceptions: true
    };

    var claudeResponse = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', claudeOptions);
    var claudeData = JSON.parse(claudeResponse.getContentText());

    if (!claudeData.content || claudeData.content.length === 0) {
      return jsonpOut(e, { status: 'error', message: 'Claude did not return a response. Please try again.' });
    }

    var condensed = '';
    var messages = [{ role: 'user', content: prompt }];
    var maxRounds = 5;
    var rounds = 0;
    var currentData = claudeData;

    while (rounds < maxRounds) {
      rounds++;
      var stopReason = currentData.stop_reason || '';

      var textBlocks = currentData.content.filter(function(b) { return b.type === 'text'; });
      if (textBlocks.length > 0) {
        var txt = textBlocks.map(function(b) { return b.text; }).join('\n\n').trim();
        if (txt) condensed = txt;
      }

      if (stopReason === 'end_turn') break;

      if (stopReason === 'tool_use') {
        messages.push({ role: 'assistant', content: currentData.content });
        var toolResults = currentData.content
          .filter(function(b) { return b.type === 'tool_use'; })
          .map(function(b) { return { type: 'tool_result', tool_use_id: b.id, content: '' }; });
        messages.push({ role: 'user', content: toolResults });

        var nextPayload = {
          model: 'claude-sonnet-4-6',
          max_tokens: 1000,
          tools: [{ type: 'web_search_20250305', name: 'web_search' }],
          messages: messages
        };
        var nextOptions = {
          method: 'post',
          contentType: 'application/json',
          headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
          payload: JSON.stringify(nextPayload),
          muteHttpExceptions: true
        };
        var nextResponse = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', nextOptions);
        currentData = JSON.parse(nextResponse.getContentText());
      } else {
        break;
      }
    }

    if (!condensed) {
      return jsonpOut(e, { status: 'error', message: 'Condensation failed. Please try again.' });
    }

    var ss      = SpreadsheetApp.getActiveSpreadsheet();
    var tabName = 'Essays';
    var sheet   = ss.getSheetByName(tabName);

    if (!sheet) {
      sheet = ss.insertSheet(tabName);
      sheet.appendRow(['Timestamp', 'IMS PIN', 'Aeon URL']);
      sheet.getRange(1, 1, 1, 3).setFontWeight('bold');
      sheet.setFrozenRows(1);
      sheet.setColumnWidth(1, 160);
      sheet.setColumnWidth(2, 140);
      sheet.setColumnWidth(3, 500);
    }

    sheet.appendRow([timestamp, pin, url]);

    return jsonpOut(e, { status: 'ok', condensed: condensed });

  } catch(err) {
    return jsonpOut(e, { status: 'error', message: err.toString() });
  }
}

// ── handleAeonCheck (v7) ─────────────────────────────────────────────
function handleAeonCheck(e) {
  try {
    var pin = (e.parameter.pin || '').toString().trim().toUpperCase();

    if (!/^(STU|IMS)\d{10}$/.test(pin)) {
      return jsonOut({ status: "invalid_pin" });
    }

    var ss    = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName("Essays");

    if (!sheet) {
      return jsonOut({ status: "ok" });
    }

    var data = sheet.getDataRange().getValues();
    if (data.length <= 1) {
      return jsonOut({ status: "ok" });
    }

    var today = Utilities.formatDate(new Date(), "Asia/Kolkata", "dd/MM/yyyy");

    var globalCount = 0;
    var pinCount    = 0;

    for (var i = 1; i < data.length; i++) {
      var row       = data[i];
      var rowTs     = (row[0] || '').toString().trim();
      var rowPin    = (row[1] || '').toString().trim().toUpperCase();

      var rowDate = rowTs.split(',')[0].trim();

      if (rowDate !== today) continue;

      globalCount++;
      if (rowPin === pin) pinCount++;
    }

    if (globalCount >= AEON_DAILY_CAP) {
      return jsonOut({ status: "blocked_global", count: globalCount });
    }

    if (pinCount >= 1) {
      return jsonOut({ status: "blocked_pin", pin: pin });
    }

    return jsonOut({ status: "ok", globalCount: globalCount });

  } catch(err) {
    return jsonOut({ status: "error", message: err.toString() });
  }
}

// ── handleFastestTimes (v6) ──────────────────────────────────────────
function handleFastestTimes(e) {
  try {
    var testName = (e.parameter.testName || '').toString().trim();
    if (!testName) {
      return jsonOut({ status: "error", message: "testName required" });
    }

    var ss    = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName("All Responses");
    if (!sheet) {
      return jsonOut({ status: "success", fastest: [] });
    }

    var data    = sheet.getDataRange().getValues();
    var fastest = [];

    for (var i = 1; i < data.length; i++) {
      var row        = data[i];
      var rowTest    = (row[1] || '').toString().trim();
      var rowPin     = (row[3] || '').toString().trim().toUpperCase();

      if (rowTest !== testName) continue;
      if (ADMIN_PINS.indexOf(rowPin) !== -1) continue;

      var qTimes = [];
      try { qTimes = JSON.parse(row[14] || '[]'); } catch(x) {}
      if (!Array.isArray(qTimes) || qTimes.length === 0) continue;

      for (var j = 0; j < qTimes.length; j++) {
        var t = qTimes[j];
        if (t === null || t === undefined || t <= 0) continue;
        var secs = parseInt(t);
        if (isNaN(secs)) continue;
        if (fastest[j] === undefined || fastest[j] === null || secs < fastest[j]) {
          fastest[j] = secs;
        }
      }
    }

    var maxLen = fastest.length;
    for (var k = 0; k < maxLen; k++) {
      if (fastest[k] === undefined) fastest[k] = null;
    }

    return jsonOut({ status: "success", fastest: fastest });

  } catch(err) {
    return jsonOut({ status: "error", message: err.toString() });
  }
}

// ── parseRow ─────────────────────────────────────────────────────────
function parseRow(row) {
  try {
    var testName = (row[1] || '').toString();
    var testNum  = parseInt(testName.replace(/\D+/g, '')) || 0;

    var sectionErrors  = {};
    var wrongQuestions = [];
    var studentAnswers = [];
    var questionTimes  = [];
    var topicErrors    = {};                                    // ← v9

    try { sectionErrors  = JSON.parse(row[11] || '{}'); } catch(x) {}
    try { wrongQuestions = JSON.parse(row[12] || '[]'); } catch(x) {}
    try { studentAnswers = JSON.parse(row[13] || '[]'); } catch(x) {}
    try { questionTimes  = JSON.parse(row[14] || '[]'); } catch(x) {}
    try { topicErrors    = JSON.parse(row[15] || '{}'); } catch(x) {}   // ← v9

    return {
      test:           testNum,
      testName:       testName,
      name:           (row[2]  || '').toString().trim(),
      pin:            (row[3]  || '').toString().trim().toUpperCase(),
      batch:          (row[4]  || '').toString().trim(),
      score:          parseInt(row[5])  || 0,
      correct:        parseInt(row[6])  || 0,
      wrong:          parseInt(row[7])  || 0,
      skipped:        parseInt(row[8])  || 0,
      maxMarks:       parseInt(row[9])  || 180,
      timeTaken:      (row[10] || '').toString(),
      timestamp:      (row[0]  || '').toString(),
      sectionErrors:  sectionErrors,
      wrongQuestions: wrongQuestions,
      studentAnswers: studentAnswers,
      questionTimes:  questionTimes,
      topicErrors:    topicErrors,                               // ← v9
      // v10.7
      tsIso:          (row[0] instanceof Date) ? row[0].toISOString() : '',
      submissionId:   (row[16] || '').toString(),
      timeSecs:       (row[17] === '' || row[17] === undefined || row[17] === null) ? timeToSeconds_(row[10]) : (parseInt(row[17]) || 0),
      firstAnswers:   (function(){ try { return JSON.parse(row[19] || '[]'); } catch(x) { return []; } })()
    };
  } catch(x) {
    return null;
  }
}

// ── handleRLS ────────────────────────────────────────────────────────
function handleRLS(data) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var tabName = "RLS Responses";
    var sheet = ss.getSheetByName(tabName);

    if (!sheet) {
      sheet = ss.insertSheet(tabName);
      sheet.appendRow([
        "Timestamp","Test Name","Name","PIN","Batch",
        "Score","Correct","Wrong","Skipped",
        "Skeleton","Passage Type","Time Taken"
      ]);
      sheet.getRange(1, 1, 1, 12).setFontWeight("bold");
      sheet.setFrozenRows(1);
    }

    sheet.appendRow([
      data.timestamp   || new Date().toLocaleString(),
      data.testName    || '',
      data.name        || '',
      data.pin         || '',
      data.batch       || '',
      data.score       || 0,
      data.correct     || 0,
      data.wrong       || 0,
      data.skipped     || 0,
      data.skeleton    || '',
      data.passageType || '',
      data.timeTaken   || ''
    ]);

    return ContentService
      .createTextOutput(JSON.stringify({ status: "ok", tab: tabName }))
      .setMimeType(ContentService.MimeType.JSON);

  } catch(err) {
    return ContentService
      .createTextOutput(JSON.stringify({ status: "error", message: err.toString() }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

// ── handleRLSGet ─────────────────────────────────────────────────────
function handleRLSGet(e) {
  try {
    var pin   = (e.parameter.pin   || '').trim().toUpperCase();
    var batch = (e.parameter.batch || '').trim();

    if (!pin) {
      return jsonOut({ status: "error", message: "pin required" });
    }

    var ss    = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName("RLS Responses");
    if (!sheet) {
      return jsonOut({ status: "success", isAdmin: false, data: [] });
    }

    var isAdmin = (ADMIN_PINS.indexOf(pin) !== -1 && batch === 'Admin');
    var data    = sheet.getDataRange().getValues();
    var results = [];

    for (var i = 1; i < data.length; i++) {
      var row    = data[i];
      var rowPin = (row[3] || '').toString().trim().toUpperCase();
      if (isAdmin || rowPin === pin) {
        var entry = parseRLSRow(row);
        if (entry) results.push(entry);
      }
    }

    return jsonOut({ status: "success", isAdmin: isAdmin, data: results });

  } catch(err) {
    return jsonOut({ status: "error", message: err.toString() });
  }
}

// ── handleMyTopics ───────────────────────────────────────────────────
function handleMyTopics(e) {
  try {
    var pin = (e.parameter.pin || '').trim().toUpperCase();

    if (!pin) {
      return jsonOut({ status: "error", message: "pin required" });
    }
    if (ADMIN_PINS.indexOf(pin) !== -1) {
      return jsonOut({ status: "error", message: "use admin path for admin PINs" });
    }

    var ss    = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName("All Responses");
    if (!sheet) {
      return jsonOut({ status: "error", message: "All Responses tab not found" });
    }

    var data    = sheet.getDataRange().getValues();
    var results = [];

    for (var i = 1; i < data.length; i++) {
      var row    = data[i];
      var rowPin = (row[3] || '').toString().trim().toUpperCase();
      if (rowPin !== pin) continue;

      var testName = (row[1] || '').toString();
      var testNum  = parseInt(testName.replace(/\D+/g, '')) || 0;

      var wrongQuestions = [];
      var studentAnswers = [];
      try { wrongQuestions = JSON.parse(row[12] || '[]'); } catch(x) {}
      try { studentAnswers = JSON.parse(row[13] || '[]'); } catch(x) {}

      results.push({
        test:           testNum,
        testName:       testName,
        score:          parseInt(row[5])  || 0,
        correct:        parseInt(row[6])  || 0,
        wrong:          parseInt(row[7])  || 0,
        skipped:        parseInt(row[8])  || 0,
        wrongQuestions: wrongQuestions,
        studentAnswers: studentAnswers
      });
    }

    var byTest = {};
    for (var j = 0; j < results.length; j++) {
      var r = results[j];
      if (!byTest[r.test] || r.score > byTest[r.test].score) byTest[r.test] = r;
    }

    var deduped = [];
    for (var t in byTest) { deduped.push(byTest[t]); }
    deduped.sort(function(a, b) { return a.test - b.test; });

    return jsonOut({ status: "success", pin: pin, data: deduped });

  } catch(err) {
    return jsonOut({ status: "error", message: err.toString() });
  }
}

// ── handleSelfStudy ──────────────────────────────────────────────────
function handleSelfStudy(data) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var tabName = "Self Study";
    var sheet = ss.getSheetByName(tabName);

    if (!sheet) {
      sheet = ss.insertSheet(tabName);
      sheet.appendRow([
        "Timestamp","Session","Name","PIN","Batch",
        "Time Taken","Exit Score (%)","Correct","Total","Answers"
      ]);
      sheet.getRange(1, 1, 1, 10).setFontWeight("bold");
      sheet.setFrozenRows(1);
    }

    sheet.appendRow([
      data.timestamp   || new Date().toLocaleString(),
      data.sessionName || '',
      data.name        || '',
      data.pin         || '',
      data.batch       || '',
      data.timeTaken   || '',
      data.exitScore   || 0,
      data.exitCorrect || 0,
      data.exitTotal   || 0,
      data.answers     || ''
    ]);

    return ContentService
      .createTextOutput(JSON.stringify({ status: "ok", tab: tabName }))
      .setMimeType(ContentService.MimeType.JSON);

  } catch(err) {
    return ContentService
      .createTextOutput(JSON.stringify({ status: "error", message: err.toString() }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

// ── parseRLSRow ──────────────────────────────────────────────────────
function parseRLSRow(row) {
  try {
    var testName = (row[1] || '').toString();
    var weekNum  = parseInt(testName.replace(/\D+/g, '')) || 0;
    return {
      week:        weekNum,
      testName:    testName,
      name:        (row[2]  || '').toString().trim(),
      pin:         (row[3]  || '').toString().trim().toUpperCase(),
      batch:       (row[4]  || '').toString().trim(),
      score:       parseInt(row[5])  || 0,
      correct:     parseInt(row[6])  || 0,
      wrong:       parseInt(row[7])  || 0,
      skipped:     parseInt(row[8])  || 0,
      skeleton:    (row[9]  || '').toString(),
      passageType: (row[10] || '').toString(),
      timeTaken:   (row[11] || '').toString(),
      timestamp:   (row[0]  || '').toString()
    };
  } catch(x) {
    return null;
  }
}

// ── jsonpOut ──────────────────────────────────────────────────────────────
function jsonpOut(e, obj) {
  var callback = (e && e.parameter && e.parameter.callback) ? e.parameter.callback.toString().trim() : '';
  var json = JSON.stringify(obj);
  if (callback) {
    return ContentService
      .createTextOutput(callback + '(' + json + ')')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService
    .createTextOutput(json)
    .setMimeType(ContentService.MimeType.JSON);
}

// ── jsonOut ───────────────────────────────────────────────────────────
function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ── writeToTab ───────────────────────────────────────────────────────
function writeToTab(ss, tabName, headers, row) {
  var sheet = ss.getSheetByName(tabName);
  if (!sheet) {
    sheet = ss.insertSheet(tabName);
    sheet.appendRow(headers);
  }
  // v10.7: write under a lock so two simultaneous submissions cannot land on
  // the same row, and force PIN (col 4) and Batch (col 5) to text BEFORE the
  // values arrive, so "28E110" stays a string instead of becoming 2.8E+111.
  var lock = LockService.getScriptLock();
  var locked = false;
  try { locked = lock.tryLock(10000); } catch (x) {}
  try {
    var r = sheet.getLastRow() + 1;
    var n = row.length;
    var rng = sheet.getRange(r, 1, 1, n);
    sheet.getRange(r, 4, 1, 2).setNumberFormat('@');
    if (n >= 17) sheet.getRange(r, 17, 1, 1).setNumberFormat('@');
    if (n >= 19) sheet.getRange(r, 19, 1, 1).setNumberFormat('@');
    rng.setValues([row]);
  } finally {
    if (locked) lock.releaseLock();
  }
}

// ── v10.7 timeToSeconds_ ─────────────────────────────────────────────
// Normalises every historic timeTaken shape to integer seconds, or '' if
// unreadable. Prefers an explicit numeric timeSecs sent by the client.
function timeToSeconds_(t, explicitSecs) {
  if (explicitSecs !== undefined && explicitSecs !== null && explicitSecs !== '' && isFinite(explicitSecs)) {
    return Math.max(0, Math.round(Number(explicitSecs)));
  }
  if (t === undefined || t === null) return '';
  if (t instanceof Date) {
    // A duration cell: Sheets serial day 0 = 30 Dec 1899. Clients sent mm:ss which
    // Sheets stored as hh:mm (minutes in the hour slot); old clients sent "N mins"
    // which lands in the minute slot with hours = 0.
    var ms = t.getTime() - Date.UTC(1899, 11, 30) - t.getTimezoneOffset() * 60000;
    var totalMin = Math.round(ms / 60000);
    var hh = Math.floor(totalMin / 60), mm = totalMin % 60;
    if (isNaN(totalMin) || totalMin < 0) return '';
    return hh > 0 ? hh * 60 + mm : mm * 60;
  }
  if (typeof t === 'number' && isFinite(t)) return Math.max(0, Math.round(t));
  var s = String(t).trim();
  if (!s) return '';
  var m;
  if ((m = s.match(/^(\d+)\s*(?:min|mins|minutes)\b/i))) return parseInt(m[1], 10) * 60;
  if ((m = s.match(/^(\d{1,2}):(\d{2}):(\d{2})$/))) {
    // Historic quirk: clients send mm:ss (fmtTime), Sheets stores it as hh:mm:ss
    // with the minutes in the hours slot and :00 seconds. A genuine hh:mm:ss
    // has non-zero seconds.
    var h = +m[1], mi = +m[2], se = +m[3];
    return (se === 0) ? (h * 60 + mi) : (h * 3600 + mi * 60 + se);
  }
  if ((m = s.match(/^(\d{1,3}):(\d{2})$/))) return (+m[1]) * 60 + (+m[2]);
  if ((m = s.match(/^[\d.]+$/))) return Math.round(parseFloat(s));
  return '';
}

// ── createTest13Leaderboard ──────────────────────────────────────────
function createTest13Leaderboard() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var allSheets = ss.getSheets();
  var allData = [];

  for (var s = 0; s < allSheets.length; s++) {
    var sheet = allSheets[s];
    var sheetName = sheet.getName();
    if (sheetName === 'Test 13 Leaderboard') continue;

    var data = sheet.getDataRange().getValues();
    if (data.length < 2) continue;

    var headerRow = -1;
    var colTest = -1, colName = -1, colBatch = -1, colScore = -1;
    for (var r = 0; r < Math.min(5, data.length); r++) {
      for (var c = 0; c < data[r].length; c++) {
        var cell = String(data[r][c]).trim().toLowerCase();
        if (cell === 'test') colTest = c;
        if (cell === 'name') colName = c;
        if (cell === 'batch') colBatch = c;
        if (cell === 'score') colScore = c;
      }
      if (colTest >= 0 && colName >= 0 && colScore >= 0) { headerRow = r; break; }
    }
    if (headerRow < 0) continue;

    for (var r2 = headerRow + 1; r2 < data.length; r2++) {
      var row2 = data[r2];
      var testVal = String(row2[colTest] || '').trim();
      if (testVal.indexOf('13') < 0) continue;
      if (/\b13\b/.test(testVal) === false && testVal.indexOf('Paper 13') < 0) continue;
      var name  = String(row2[colName]  || '').trim();
      var batch = colBatch >= 0 ? String(row2[colBatch] || '').trim() : sheetName;
      var score = parseFloat(row2[colScore]);
      if (!name || isNaN(score)) continue;
      allData.push({ name: name, batch: batch, score: score });
    }
  }

  if (allData.length === 0) {
    SpreadsheetApp.getUi().alert('No Test 13 data found across all sheets.');
    return;
  }

  var seen = {};
  var deduped2 = [];
  for (var i = 0; i < allData.length; i++) {
    var key = allData[i].name.toLowerCase().trim();
    if (!seen[key] || allData[i].score > seen[key].score) seen[key] = allData[i];
  }
  for (var k2 in seen) { deduped2.push(seen[k2]); }
  deduped2.sort(function(a, b) { return b.score - a.score; });
  var top10 = deduped2.slice(0, 10);

  var existingSheet = ss.getSheetByName('Test 13 Leaderboard');
  if (existingSheet) ss.deleteSheet(existingSheet);
  var lb = ss.insertSheet('Test 13 Leaderboard');

  var totalRows = 30, totalCols = 26, tableCols = 4;
  var tableRows = top10.length + 1;
  var startRow  = Math.floor((totalRows - tableRows) / 2) + 1;
  var startCol  = Math.floor((totalCols - tableCols) / 2) + 1;

  lb.getRange(startRow, startCol, 1, 4).setValues([['Rank', 'Name', 'Batch', 'Score']]);
  var hdr = lb.getRange(startRow, startCol, 1, 4);
  hdr.setBackground('#1a237e'); hdr.setFontColor('#ffffff');
  hdr.setFontWeight('bold'); hdr.setFontSize(12); hdr.setHorizontalAlignment('center');

  var dataWithRank = top10.map(function(item, idx) { return [idx+1, item.name, item.batch, item.score]; });
  lb.getRange(startRow+1, startCol, top10.length, 4).setValues(dataWithRank);

  for (var j2 = 0; j2 < top10.length; j2++) {
    var rng = lb.getRange(startRow+1+j2, startCol, 1, 4);
    rng.setBackground(j2%2===0 ? '#e8eaf6' : '#ffffff');
    rng.setHorizontalAlignment('center'); rng.setFontSize(11);
  }

  lb.setColumnWidth(startCol, 60); lb.setColumnWidth(startCol+1, 200);
  lb.setColumnWidth(startCol+2, 100); lb.setColumnWidth(startCol+3, 80);
  lb.getRange(startRow, startCol, tableRows, 4)
    .setBorder(true,true,true,true,true,true,'#000000',SpreadsheetApp.BorderStyle.SOLID);

  var titleRow = startRow - 2;
  if (titleRow >= 1) {
    var titleCell = lb.getRange(titleRow, startCol, 1, 4);
    titleCell.merge(); titleCell.setValue('Test 13 - Top 10 Leaderboard');
    titleCell.setFontSize(16); titleCell.setFontWeight('bold');
    titleCell.setHorizontalAlignment('center'); titleCell.setFontColor('#1a237e');
  }

  ss.setActiveSheet(lb);
  SpreadsheetApp.getUi().alert('Test 13 Leaderboard created successfully with ' + top10.length + ' entries!');
}

function buildCumulativeLeaderboard() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var allResponses = ss.getSheetByName('All Responses');
  if (!allResponses) {
    SpreadsheetApp.getUi().alert('All Responses sheet not found!');
    return;
  }

  var data = allResponses.getDataRange().getValues();
  var COL_TEST = 1, COL_NAME = 2, COL_PIN = 3, COL_BATCH = 4, COL_SCORE = 5;

  var validTests = [
    'Road to IIM Paper 11','Road to IIM Paper 12','Road to IIM Paper 13',
    'Road to IIM Paper 14','Road to IIM Paper 15','Road to IIM Paper 16',
    'Road to IIM Paper 17','Road to IIM Paper 18'
  ];

  var EXCLUDED_PIN = 'STU0001181746';
  var studentMap = {};

  for (var i = 1; i < data.length; i++) {
    var row3 = data[i];
    var testName2 = String(row3[COL_TEST]).trim();
    var pin2 = String(row3[COL_PIN]).trim();
    var name2 = String(row3[COL_NAME]).trim();
    var batch2 = String(row3[COL_BATCH]).trim();
    var score2 = Number(row3[COL_SCORE]);

    if (validTests.indexOf(testName2) === -1) continue;

    var validPin = false;
    if (pin2.toUpperCase().startsWith('STU') || pin2.toUpperCase().startsWith('IMS')) {
      validPin = true;
    } else if (/^\d{10}$/.test(pin2)) {
      validPin = true;
    }
    if (!validPin) continue;
    if (pin2.toUpperCase() === EXCLUDED_PIN.toUpperCase()) continue;

    var testNum2 = testName2.replace('Road to IIM Paper ', '');

    if (!studentMap[pin2]) {
      studentMap[pin2] = { name: name2, batch: batch2, pin: pin2, testScores: {} };
    }

    if (studentMap[pin2].testScores[testNum2] === undefined || score2 > studentMap[pin2].testScores[testNum2]) {
      studentMap[pin2].testScores[testNum2] = score2;
    }
    studentMap[pin2].name = name2;
    studentMap[pin2].batch = batch2;
  }

  var leaderboard = [];
  for (var pin3 in studentMap) {
    var student = studentMap[pin3];
    var testScores2 = student.testScores;
    var total = 0, count = 0;
    for (var t2 in testScores2) { total += testScores2[t2]; count++; }
    var avg = count > 0 ? (total / count) : 0;
    leaderboard.push({ name: student.name, batch: student.batch, pin: pin3, total: total, count: count, avg: avg });
  }

  leaderboard.sort(function(a, b) { return b.total - a.total; });
  var top10b = leaderboard.slice(0, 10);

  var lb2 = ss.getSheetByName('Cumulative Leaderboard');
  if (!lb2) { lb2 = ss.insertSheet('Cumulative Leaderboard'); }
  lb2.clearContents(); lb2.clearFormats();

  lb2.getRange('A1:E1').merge();
  lb2.getRange('A1').setValue('Cumulative Leaderboard - Tests 11 to 18 (Top 10)');
  lb2.getRange('A1').setFontSize(14).setFontWeight('bold').setHorizontalAlignment('center');
  lb2.getRange('A1').setBackground('#1a237e').setFontColor('#ffffff');

  lb2.getRange('A2:E2').setValues([['Rank','Name','Batch','Total Score','Average Score']]);
  lb2.getRange('A2:E2').setFontWeight('bold').setBackground('#1a237e').setFontColor('#ffffff')
    .setHorizontalAlignment('center').setFontSize(12);

  for (var k3 = 0; k3 < top10b.length; k3++) {
    var s2 = top10b[k3];
    var rowNum = k3 + 3;
    lb2.getRange(rowNum, 1, 1, 5).setValues([[k3+1, s2.name, s2.batch, s2.total, Math.round(s2.avg*100)/100]]);
    lb2.getRange(rowNum, 1, 1, 5).setBackground(k3%2===0 ? '#e8eaf6' : '#ffffff')
      .setHorizontalAlignment('center').setFontSize(11);
  }

  lb2.setColumnWidth(1,60); lb2.setColumnWidth(2,200); lb2.setColumnWidth(3,100);
  lb2.setColumnWidth(4,100); lb2.setColumnWidth(5,120);
  lb2.getRange(1,1,top10b.length+2,5)
    .setBorder(true,true,true,true,true,true,'#000000',SpreadsheetApp.BorderStyle.SOLID);

  ss.setActiveSheet(lb2);
  SpreadsheetApp.getUi().alert('Cumulative Leaderboard (Tests 11-18) created with ' + top10b.length + ' entries!');
}

function auditTrackerSheet_TEMP() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheets = ss.getSheets();
  var errorReport = [];
  var errorCellPattern = /^#(REF|VALUE|N\/A|DIV\/0|NAME\?|NUM|NULL|ERROR)/;

  sheets.forEach(function(sheet){
    var name = sheet.getName();
    var range = sheet.getDataRange();
    var numRows = range.getNumRows();
    var numCols = range.getNumColumns();
    if (numRows === 0 || numCols === 0) return;
    var values = range.getValues();
    for (var r = 0; r < values.length; r++) {
      for (var c = 0; c < values[r].length; c++) {
        var val = values[r][c];
        if (typeof val === 'string' && errorCellPattern.test(val)) {
          errorReport.push(name + '!R' + (r+1) + 'C' + (c+1) + ' = ' + val);
        }
      }
    }
  });

  Logger.log('ERROR_CELLS_COUNT: ' + errorReport.length);
  Logger.log(JSON.stringify(errorReport));

  // Audit "All Responses" sheet for data quality issues
  var ar = ss.getSheetByName('All Responses');
  var dqReport = { blankName: [], blankPin: [], badPinFormat: [], nonNumericScore: [], blankBatch: [], exactDuplicates: [] };
  if (ar) {
    var data = ar.getDataRange().getValues();
    var header = data[0];
    var seen = {};
    for (var i = 1; i < data.length; i++) {
      var row = data[i];
      var ts = row[0], test = row[1], nm = row[2], pin = row[3], batch = row[4], score = row[5];
      var rowNum = i + 1;
      if (!nm || String(nm).trim() === '') dqReport.blankName.push(rowNum);
      if (!pin || String(pin).trim() === '') dqReport.blankPin.push(rowNum);
      else if (!/^STU\d+$/i.test(String(pin).trim()) ) dqReport.badPinFormat.push(rowNum + ':' + pin);
      if (!batch || String(batch).trim() === '') dqReport.blankBatch.push(rowNum);
      if (score === '' || score === null || isNaN(Number(score))) dqReport.nonNumericScore.push(rowNum + ':' + score);
      var key = ts + '|' + test + '|' + pin;
      if (seen[key]) dqReport.exactDuplicates.push(rowNum + ' dup of ' + seen[key]);
      else seen[key] = rowNum;
    }
  }
  Logger.log('DQ_REPORT: ' + JSON.stringify(dqReport));
}


function inspectRefError_TEMP() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('Batch vs Test Summary');
  var out = [];
  var range = sh.getRange(1,1,5,5);
  var formulas = range.getFormulas();
  var values = range.getValues();
  for (var r=0;r<5;r++){
    var rowInfo = [];
    for (var c=0;c<5;c++){
      rowInfo.push('R'+(r+1)+'C'+(c+1)+' formula=['+formulas[r][c]+'] value=['+values[r][c]+']');
    }
    out.push(rowInfo.join(' | '));
  }
  Logger.log(out.join('\n'));
}


function auditTimestampsAndBatch_TEMP() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var ar = ss.getSheetByName('All Responses');
  var data = ar.getDataRange().getValues();
  var raw = ar.getDataRange();
  var displayValues = raw.getDisplayValues();

  var outOfOrder = [];
  var badFormat = [];
  var prevDate = null;
  var prevRow = null;

  for (var i = 1; i < data.length; i++) {
    var rowNum = i + 1;
    var cellVal = data[i][0];
    var disp = displayValues[i][0];
    var d = null;
    if (Object.prototype.toString.call(cellVal) === '[object Date]') {
      d = cellVal;
    } else if (typeof cellVal === 'string') {
      var parsed = new Date(cellVal);
      if (!isNaN(parsed.getTime())) d = parsed;
    }
    if (!d) {
      badFormat.push(rowNum + ':' + disp);
      continue;
    }
    if (prevDate && d.getTime() < prevDate.getTime()) {
      outOfOrder.push(rowNum + ' (' + disp + ') < row' + prevRow + ' (' + displayValues[prevRow-1][0] + ')');
    }
    prevDate = d;
    prevRow = rowNum;
  }

  Logger.log('BAD_FORMAT_COUNT: ' + badFormat.length);
  Logger.log('BAD_FORMAT_SAMPLE: ' + JSON.stringify(badFormat.slice(0,50)));
  Logger.log('OUT_OF_ORDER_COUNT: ' + outOfOrder.length);
  Logger.log('OUT_OF_ORDER_SAMPLE: ' + JSON.stringify(outOfOrder.slice(0,80)));

  // Batch column normalization check (column E, index 4)
  var classPrefixRows = [];
  var batchValueSet = {};
  for (var j = 1; j < data.length; j++) {
    var b = data[j][4];
    if (typeof b === 'string') {
      var trimmed = b.trim();
      batchValueSet[trimmed] = (batchValueSet[trimmed]||0) + 1;
      if (/^Class\s+/i.test(trimmed)) {
        classPrefixRows.push((j+1) + ':' + trimmed);
      }
    }
  }
  Logger.log('CLASS_PREFIX_COUNT: ' + classPrefixRows.length);
  Logger.log('CLASS_PREFIX_SAMPLE: ' + JSON.stringify(classPrefixRows.slice(0,80)));
  Logger.log('UNIQUE_BATCH_VALUES: ' + JSON.stringify(Object.keys(batchValueSet)));

  // Name -> PIN lookup, and rows with placeholder PIN
  var nameToPins = {};
  var placeholderRows = [];
  var placeholderPattern = /^(student)$/i;
  for (var k = 1; k < data.length; k++) {
    var nm = (data[k][2]||'').toString().trim();
    var pin = (data[k][3]||'').toString().trim();
    var nmKey = nm.toLowerCase();
    if (pin && !placeholderPattern.test(pin)) {
      if (!nameToPins[nmKey]) nameToPins[nmKey] = {};
      nameToPins[nmKey][pin] = (nameToPins[nmKey][pin]||0) + 1;
    }
    if (placeholderPattern.test(pin)) {
      placeholderRows.push({row:k+1, name:nm});
    }
  }
  var resolved = [];
  placeholderRows.forEach(function(pr){
    var key = pr.name.toLowerCase();
    var candidates = nameToPins[key];
    if (candidates) {
      var best = null, bestCount = 0;
      Object.keys(candidates).forEach(function(p){
        if (candidates[p] > bestCount) { best = p; bestCount = candidates[p]; }
      });
      resolved.push(pr.row + ':' + pr.name + ' -> ' + best + ' (seen ' + bestCount + 'x, options=' + JSON.stringify(candidates) + ')');
    } else {
      resolved.push(pr.row + ':' + pr.name + ' -> NO MATCH FOUND');
    }
  });
  Logger.log('PLACEHOLDER_PIN_COUNT: ' + placeholderRows.length);
  Logger.log('PLACEHOLDER_RESOLUTION: ' + JSON.stringify(resolved));
}


function diagnoseTimestampTypes_TEMP() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var ar = ss.getSheetByName('All Responses');
  var lastRow = ar.getLastRow();
  var range = ar.getRange(2, 1, lastRow - 1, 1);
  var values = range.getValues();
  var formats = range.getNumberFormats();

  var dateTypeCount = 0;
  var stringTypeCount = 0;
  var otherTypeCount = 0;
  var stringRows = [];
  var formatSet = {};

  for (var i = 0; i < values.length; i++) {
    var val = values[i][0];
    var rowNum = i + 2;
    var fmt = formats[i][0];
    formatSet[fmt] = (formatSet[fmt]||0) + 1;
    var typeStr = Object.prototype.toString.call(val);
    if (typeStr === '[object Date]') {
      dateTypeCount++;
    } else if (typeof val === 'string') {
      stringTypeCount++;
      if (stringRows.length < 30) stringRows.push(rowNum + ':[' + val + ']');
    } else {
      otherTypeCount++;
    }
  }

  Logger.log('DATE_TYPE_COUNT: ' + dateTypeCount);
  Logger.log('STRING_TYPE_COUNT: ' + stringTypeCount);
  Logger.log('OTHER_TYPE_COUNT: ' + otherTypeCount);
  Logger.log('STRING_ROWS_SAMPLE: ' + JSON.stringify(stringRows));
  Logger.log('FORMAT_SET: ' + JSON.stringify(formatSet));
}


function finalizeAuditLists_TEMP() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var ar = ss.getSheetByName('All Responses');
  var data = ar.getDataRange().getValues();

  // Classroom prefix rows
  var classroomRows = [];
  for (var i = 1; i < data.length; i++) {
    var b = (data[i][4]||'').toString().trim();
    if (/^Classroom\s+/i.test(b)) {
      classroomRows.push((i+1) + ':[' + b + '] -> [' + b.replace(/^Classroom\s+/i,'') + ']');
    }
  }
  Logger.log('CLASSROOM_ROWS_COUNT: ' + classroomRows.length);
  Logger.log('CLASSROOM_ROWS_FULL: ' + JSON.stringify(classroomRows));

  // Placeholder PIN full resolution
  var nameToPins = {};
  var placeholderRows = [];
  var placeholderPattern = /^(student)$/i;
  for (var k = 1; k < data.length; k++) {
    var nm = (data[k][2]||'').toString().trim();
    var pin = (data[k][3]||'').toString().trim();
    var nmKey = nm.toLowerCase();
    if (pin && !placeholderPattern.test(pin)) {
      if (!nameToPins[nmKey]) nameToPins[nmKey] = {};
      nameToPins[nmKey][pin] = (nameToPins[nmKey][pin]||0) + 1;
    }
    if (placeholderPattern.test(pin)) {
      placeholderRows.push({row:k+1, name:nm});
    }
  }
  var resolved = [];
  placeholderRows.forEach(function(pr){
    var key = pr.name.toLowerCase();
    var candidates = nameToPins[key];
    if (candidates) {
      var keys = Object.keys(candidates);
      var best = null, bestCount = 0;
      keys.forEach(function(p){
        if (candidates[p] > bestCount) { best = p; bestCount = candidates[p]; }
      });
      resolved.push({row:pr.row, name:pr.name, best:best, bestCount:bestCount, ambiguous: keys.length>1, allOptions:candidates});
    } else {
      resolved.push({row:pr.row, name:pr.name, best:null});
    }
  });
  Logger.log('PLACEHOLDER_TOTAL: ' + resolved.length);
  Logger.log('PLACEHOLDER_FULL_JSON: ' + JSON.stringify(resolved));
}


function applyTrackerFixes_TEMP() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('All Responses');
  var range = sheet.getDataRange();
  var values = range.getValues();
  var numRows = values.length;

  var nameMap = {};
  for (var i = 1; i < numRows; i++) {
    var name = String(values[i][2] || '').trim();
    var pin = String(values[i][3] || '').trim();
    if (!name || !pin) continue;
    if (/^student$/i.test(pin)) continue;
    var key = name.toLowerCase();
    if (!nameMap[key]) nameMap[key] = {};
    nameMap[key][pin] = (nameMap[key][pin] || 0) + 1;
  }

  function bestPin(nm) {
    var key = String(nm || '').trim().toLowerCase();
    var counts = nameMap[key];
    if (!counts) return null;
    var best = null, bestCount = 0;
    for (var p in counts) {
      if (counts[p] > bestCount) { best = p; bestCount = counts[p]; }
    }
    return best;
  }

  var pinFixes = [];
  var pinSkipped = [];
  var batchFixes = [];
  var tsFixes = [];
  var tsFailed = [];

  for (var r = 1; r < numRows; r++) {
    var rowNum = r + 1;

    var pinVal = String(values[r][3] || '').trim();
    if (/^student$/i.test(pinVal)) {
      var nmv = values[r][2];
      var resolved = bestPin(nmv);
      if (resolved) {
        pinFixes.push({row: rowNum, name: nmv, oldPin: pinVal, newPin: resolved});
      } else {
        pinSkipped.push({row: rowNum, name: nmv});
      }
    }

    var batchVal = String(values[r][4] || '');
    if (/^classroom\s+/i.test(batchVal)) {
      var newBatch = batchVal.replace(/^classroom\s+/i, '').trim();
      batchFixes.push({row: rowNum, old: batchVal, neu: newBatch});
    }

    var tsVal = values[r][0];
    if (typeof tsVal === 'string' && tsVal.trim() !== '') {
      var m = tsVal.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}),?\s*(\d{1,2}):(\d{2}):(\d{2})\s*(am|pm)$/i);
      if (m) {
        var day = parseInt(m[1], 10), month = parseInt(m[2], 10), year = parseInt(m[3], 10);
        var hour = parseInt(m[4], 10), minute = parseInt(m[5], 10), second = parseInt(m[6], 10);
        var ampm = m[7].toLowerCase();
        var hour24 = (hour % 12) + (ampm === 'pm' ? 12 : 0);
        var dateObj = new Date(year, month - 1, day, hour24, minute, second);
        if (!isNaN(dateObj.getTime())) {
          tsFixes.push({row: rowNum, old: tsVal, dateObj: dateObj});
        } else {
          tsFailed.push({row: rowNum, val: tsVal});
        }
      } else {
        tsFailed.push({row: rowNum, val: tsVal});
      }
    }
  }

  pinFixes.forEach(function(f) {
    sheet.getRange(f.row, 4).setValue(f.newPin);
  });
  batchFixes.forEach(function(f) {
    sheet.getRange(f.row, 5).setValue(f.neu);
  });
  tsFixes.forEach(function(f) {
    sheet.getRange(f.row, 1).setValue(f.dateObj);
  });

  sheet.getRange(2, 1, numRows - 1, 1).setNumberFormat('m/d/yyyy, h:mm:ss am/pm');

  Logger.log(JSON.stringify({
    pinFixedCount: pinFixes.length,
    pinSkipped: pinSkipped,
    batchFixedCount: batchFixes.length,
    tsFixedCount: tsFixes.length,
    tsFailedCount: tsFailed.length,
    tsFailedSample: tsFailed.slice(0, 10)
  }));

  Logger.log('PIN_FIXES_FULL:' + JSON.stringify(pinFixes));
}


function fixRemainingTimestamps_TEMP() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('All Responses');
  var range = sheet.getDataRange();
  var values = range.getValues();
  var numRows = values.length;

  var fixed = [];
  var stillFailed = [];

  for (var r = 1; r < numRows; r++) {
    var rowNum = r + 1;
    var tsVal = values[r][0];
    if (typeof tsVal === 'string' && tsVal.trim() !== '') {
      var d = new Date(tsVal.trim());
      if (!isNaN(d.getTime())) {
        fixed.push({row: rowNum, old: tsVal});
        sheet.getRange(rowNum, 1).setValue(d);
      } else {
        stillFailed.push({row: rowNum, val: tsVal});
      }
    }
  }

  sheet.getRange(2, 1, numRows - 1, 1).setNumberFormat('m/d/yyyy, h:mm:ss am/pm');

  Logger.log(JSON.stringify({
    fixedCount: fixed.length,
    stillFailedCount: stillFailed.length,
    stillFailedSample: stillFailed.slice(0, 20)
  }));
}


function verifyFixes_TEMP() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('All Responses');
  var range = sheet.getDataRange();
  var values = range.getValues();
  var numRows = values.length;

  var stringTsCount = 0;
  var classroomCount = 0;
  var placeholderCount = 0;
  var sampleRows = [7, 9, 80, 1749, 1751, 196, 197];

  for (var r = 1; r < numRows; r++) {
    if (typeof values[r][0] === 'string' && values[r][0].trim() !== '') stringTsCount++;
    if (/^classroom\s+/i.test(String(values[r][4] || ''))) classroomCount++;
    if (/^student$/i.test(String(values[r][3] || '').trim())) placeholderCount++;
  }

  var samples = sampleRows.map(function(rn) {
    var row = values[rn - 1];
    return {row: rn, ts: String(row[0]), name: row[2], pin: row[3], batch: row[4]};
  });

  Logger.log(JSON.stringify({
    remainingStringTimestamps: stringTsCount,
    remainingClassroomPrefix: classroomCount,
    remainingPlaceholderPins: placeholderCount,
    samples: samples
  }));
}


function auditZebarBatch_TEMP() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('All Responses');
  var range = sheet.getDataRange();
  var values = range.getValues();
  var numRows = values.length;

  var uniqueVariants = {};
  var affectedRows = [];

  for (var r = 1; r < numRows; r++) {
    var batchVal = String(values[r][4] || '');
    if (/zebar/i.test(batchVal) || /^school\s+/i.test(batchVal)) {
      uniqueVariants[batchVal] = (uniqueVariants[batchVal] || 0) + 1;
      affectedRows.push({row: r + 1, name: values[r][2], pin: values[r][3], batch: batchVal});
    }
  }

  Logger.log('UNIQUE_VARIANTS:' + JSON.stringify(uniqueVariants));
  Logger.log('AFFECTED_COUNT:' + affectedRows.length);
  Logger.log('AFFECTED_ROWS_FULL:' + JSON.stringify(affectedRows));
}


function fullBatchAudit_TEMP() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('All Responses');
  var range = sheet.getDataRange();
  var values = range.getValues();
  var numRows = values.length;

  var uniqueVariants = {};
  for (var r = 1; r < numRows; r++) {
    var batchVal = String(values[r][4] || '').trim();
    uniqueVariants[batchVal] = (uniqueVariants[batchVal] || 0) + 1;
  }

  var schoolVariants = {};
  for (var k in uniqueVariants) {
    if (/^school\s+/i.test(k)) schoolVariants[k] = uniqueVariants[k];
  }

  Logger.log('ALL_UNIQUE_COUNT:' + Object.keys(uniqueVariants).length);
  Logger.log('ALL_UNIQUE_VARIANTS:' + JSON.stringify(uniqueVariants));
  Logger.log('SCHOOL_PREFIX_VARIANTS:' + JSON.stringify(schoolVariants));
}


function resolveZebarBatches_TEMP() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('All Responses');
  var range = sheet.getDataRange();
  var values = range.getValues();
  var numRows = values.length;

  function isZebar(v) {
    var s = String(v || '').trim();
    return /zebar/i.test(s);
  }
  function isProperCode(v) {
    var s = String(v || '').trim();
    if (!s) return false;
    if (isZebar(s)) return false;
    return true;
  }

  // Build PIN -> proper batch frequency map (using PIN as key since more reliable than name)
  var pinMap = {};
  for (var i = 1; i < numRows; i++) {
    var pin = String(values[i][3] || '').trim();
    var batch = String(values[i][4] || '').trim();
    if (!pin || !isProperCode(batch)) continue;
    if (!pinMap[pin]) pinMap[pin] = {};
    pinMap[pin][batch] = (pinMap[pin][batch] || 0) + 1;
  }
  // Also build Name -> proper batch frequency map as fallback
  var nameMap2 = {};
  for (var i2 = 1; i2 < numRows; i2++) {
    var nm = String(values[i2][2] || '').trim().toLowerCase();
    var batch2 = String(values[i2][4] || '').trim();
    if (!nm || !isProperCode(batch2)) continue;
    if (!nameMap2[nm]) nameMap2[nm] = {};
    nameMap2[nm][batch2] = (nameMap2[nm][batch2] || 0) + 1;
  }

  function bestFrom(map, key) {
    var counts = map[key];
    if (!counts) return null;
    var best = null, bestCount = 0;
    for (var p in counts) {
      if (counts[p] > bestCount) { best = p; bestCount = counts[p]; }
    }
    return best;
  }

  var resolvedByPin = [];
  var resolvedByName = [];
  var unresolved = [];

  for (var r = 1; r < numRows; r++) {
    var batchVal = String(values[r][4] || '').trim();
    if (!isZebar(batchVal)) continue;
    var rowNum = r + 1;
    var pinV = String(values[r][3] || '').trim();
    var nameV = String(values[r][2] || '').trim().toLowerCase();

    var viaPin = bestFrom(pinMap, pinV);
    if (viaPin) {
      resolvedByPin.push({row: rowNum, name: values[r][2], pin: pinV, old: batchVal, neu: viaPin});
      continue;
    }
    var viaName = bestFrom(nameMap2, nameV);
    if (viaName) {
      resolvedByName.push({row: rowNum, name: values[r][2], pin: pinV, old: batchVal, neu: viaName});
      continue;
    }
    unresolved.push({row: rowNum, name: values[r][2], pin: pinV, old: batchVal});
  }

  Logger.log(JSON.stringify({
    resolvedByPinCount: resolvedByPin.length,
    resolvedByNameCount: resolvedByName.length,
    unresolvedCount: unresolved.length
  }));
  Logger.log('RESOLVED_BY_PIN_SAMPLE:' + JSON.stringify(resolvedByPin.slice(0, 15)));
  Logger.log('RESOLVED_BY_NAME_SAMPLE:' + JSON.stringify(resolvedByName.slice(0, 15)));
  Logger.log('UNRESOLVED_SAMPLE:' + JSON.stringify(unresolved.slice(0, 30)));
}


function applyZebarFixes_TEMP() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('All Responses');
  var range = sheet.getDataRange();
  var values = range.getValues();
  var numRows = values.length;

  function isZebar(v) {
    var s = String(v || '').trim();
    return /zebar/i.test(s);
  }

  var krishaFixed = [];
  var normalized = [];

  for (var r = 1; r < numRows; r++) {
    var rowNum = r + 1;
    var batchVal = String(values[r][4] || '').trim();
    if (!isZebar(batchVal)) continue;
    var pinV = String(values[r][3] || '').trim();

    if (pinV === 'STU0001183631') {
      sheet.getRange(rowNum, 5).setValue('A2708');
      krishaFixed.push(rowNum);
    } else if (batchVal !== 'Zebar') {
      sheet.getRange(rowNum, 5).setValue('Zebar');
      normalized.push({row: rowNum, old: batchVal});
    }
  }

  Logger.log(JSON.stringify({
    krishaFixedCount: krishaFixed.length,
    krishaFixedRows: krishaFixed,
    normalizedCount: normalized.length,
    normalizedSample: normalized.slice(0, 30)
  }));
}


function applyZebarFixesV2_TEMP() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('All Responses');
  var range = sheet.getDataRange();
  var values = range.getValues();
  var numRows = values.length;

  function isZebar(v) {
    var s = String(v || '').trim();
    return /zebar/i.test(s);
  }
  function isProperCode(v) {
    var s = String(v || '').trim();
    if (!s) return false;
    if (isZebar(s)) return false;
    return true;
  }

  var pinMap = {};
  for (var i = 1; i < numRows; i++) {
    var pin = String(values[i][3] || '').trim();
    var batch = String(values[i][4] || '').trim();
    if (!pin || !isProperCode(batch)) continue;
    if (!pinMap[pin]) pinMap[pin] = {};
    pinMap[pin][batch] = (pinMap[pin][batch] || 0) + 1;
  }
  var nameMap = {};
  for (var i2 = 1; i2 < numRows; i2++) {
    var nm = String(values[i2][2] || '').trim().toLowerCase();
    var batch2 = String(values[i2][4] || '').trim();
    if (!nm || !isProperCode(batch2)) continue;
    if (!nameMap[nm]) nameMap[nm] = {};
    nameMap[nm][batch2] = (nameMap[nm][batch2] || 0) + 1;
  }
  function bestFrom(map, key) {
    var counts = map[key];
    if (!counts) return null;
    var best = null, bestCount = 0;
    for (var p in counts) {
      if (counts[p] > bestCount) { best = p; bestCount = counts[p]; }
    }
    return best;
  }

  var resolvedFixed = [];
  var normalized = [];

  for (var r = 1; r < numRows; r++) {
    var rowNum = r + 1;
    var batchVal = String(values[r][4] || '').trim();
    if (!isZebar(batchVal)) continue;
    var pinV = String(values[r][3] || '').trim();
    var nameV = String(values[r][2] || '').trim().toLowerCase();

    var resolved = bestFrom(pinMap, pinV) || bestFrom(nameMap, nameV);
    if (resolved) {
      sheet.getRange(rowNum, 5).setValue(resolved);
      resolvedFixed.push({row: rowNum, name: values[r][2], pin: pinV, old: batchVal, neu: resolved});
    } else if (batchVal !== 'Zebar') {
      sheet.getRange(rowNum, 5).setValue('Zebar');
      normalized.push({row: rowNum, old: batchVal});
    }
  }

  Logger.log(JSON.stringify({
    resolvedFixedCount: resolvedFixed.length,
    resolvedFixed: resolvedFixed,
    normalizedCount: normalized.length,
    normalizedSample: normalized.slice(0, 30)
  }));
}


function checkZebarState_TEMP() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('All Responses');
  var range = sheet.getDataRange();
  var values = range.getValues();
  var numRows = values.length;
  var counts = {};
  for (var r = 1; r < numRows; r++) {
    var b = String(values[r][4] || '').trim();
    if (/zebar/i.test(b)) {
      counts[b] = (counts[b] || 0) + 1;
    }
  }
  Logger.log('CURRENT_ZEBAR_STATE:' + JSON.stringify(counts));
}

// ════════════════════════════════════════════════════════════════════
// v10 — PROFILE ENDPOINT (constellation homepage)
//
// CALL:  GET {EXEC_URL}?mode=profile&pin=STU0001183631
// Works with or without the STU prefix — matching is digit-normalized
// (digits only, leading zeros stripped — same rule as the whitelist).
// Returns per-test attempts/best/last, activeDays, streak, weakTopics.
// Admin PINs excluded. 120s per-PIN cache.
// ════════════════════════════════════════════════════════════════════

var PROFILE_CACHE_SECS = 120;

function handleProfile(e) {
  try {
    var rawPin = (e.parameter.pin || '').toString().trim().toUpperCase();
    var pinKey = profNormPin_(rawPin);
    if (!pinKey) {
      return jsonpOut(e, { status: 'error', message: 'pin required' });
    }
    if (ADMIN_PINS.indexOf(rawPin) !== -1) {
      return jsonpOut(e, { status: 'error', message: 'use admin path for admin PINs' });
    }

    var cache = CacheService.getScriptCache();
    var hit = cache.get('profile_' + pinKey);
    if (hit) return jsonpOut(e, JSON.parse(hit));

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName('All Responses');
    if (!sheet) {
      return jsonpOut(e, { status: 'error', message: 'All Responses tab not found' });
    }

    var data = sheet.getDataRange().getValues();
    var tests = {}, days = {}, topicAgg = {};
    var name = '', batch = '', lastTs = 0;

    for (var i = 1; i < data.length; i++) {
      var row = data[i];
      var rowPinRaw = (row[3] || '').toString().trim().toUpperCase();
      if (ADMIN_PINS.indexOf(rowPinRaw) !== -1) continue;
      if (profNormPin_(rowPinRaw) !== pinKey) continue;

      var tName = (row[1] || '').toString().trim();
      var score = parseInt(row[5]) || 0;
      var ts = profParseTs_(row[0]);
      var day = ts ? Utilities.formatDate(ts, 'Asia/Kolkata', 'yyyy-MM-dd') : null;

      if (tName) {
        if (!tests[tName]) tests[tName] = { attempts: 0, best: -999999, last: null };
        tests[tName].attempts++;
        if (score > tests[tName].best) tests[tName].best = score;
        if (day && (!tests[tName].last || day > tests[tName].last)) tests[tName].last = day;
      }
      if (day) days[day] = true;

      if (ts && ts.getTime() > lastTs) {
        lastTs = ts.getTime();
        name = (row[2] || '').toString().trim();
        batch = (row[4] || '').toString().trim();
      }

      // aggregate Topic Errors (column P / index 15) — object or array, tolerate blanks
      if (row[15]) {
        try {
          var te = JSON.parse(row[15]);
          if (Object.prototype.toString.call(te) === '[object Array]') {
            for (var a = 0; a < te.length; a++) {
              if (te[a]) topicAgg[te[a]] = (topicAgg[te[a]] || 0) + 1;
            }
          } else if (te && typeof te === 'object') {
            for (var k in te) {
              topicAgg[k] = (topicAgg[k] || 0) + (Number(te[k]) || 0);
            }
          }
        } catch (x) { /* unparseable cell — skip */ }
      }
    }

    var activeDays = Object.keys(days).sort();
    var weakTopics = [];
    for (var t in topicAgg) weakTopics.push([t, topicAgg[t]]);
    weakTopics.sort(function (a, b) { return b[1] - a[1]; });

    var out = {
      status: 'success',
      pin: rawPin,
      name: name,
      batch: batch,
      tests: tests,
      activeDays: activeDays,
      streak: profStreak_(activeDays),
      weakTopics: weakTopics.slice(0, 5)
    };

    cache.put('profile_' + pinKey, JSON.stringify(out), PROFILE_CACHE_SECS);
    return jsonpOut(e, out);

  } catch (err) {
    return jsonpOut(e, { status: 'error', message: err.toString() });
  }
}

function profNormPin_(v) {
  // whitelist rule: digits only, leading zeros stripped
  return String(v == null ? '' : v).replace(/\D/g, '').replace(/^0+/, '');
}

function profParseTs_(v) {
  var d = null;

  if (Object.prototype.toString.call(v) === '[object Date]') {
    d = isNaN(v.getTime()) ? null : v;
  } else if (typeof v === 'string' && v.trim() !== '') {
    var s = v.trim();
    // 1) dd/mm/yyyy with optional time — the sheet's native format
    var m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:,?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?)?$/i);
    if (m) {
      var dd = parseInt(m[1], 10), mm = parseInt(m[2], 10), yy = parseInt(m[3], 10);
      var hh = m[4] ? parseInt(m[4], 10) : 0;
      var mi = m[5] ? parseInt(m[5], 10) : 0;
      var sec = m[6] ? parseInt(m[6], 10) : 0;
      if (m[7]) { hh = (hh % 12) + (m[7].toLowerCase() === 'pm' ? 12 : 0); }
      // dd/mm is only valid if mm <= 12; if not, the string was mm/dd
      if (mm >= 1 && mm <= 12) {
        d = new Date(yy, mm - 1, dd, hh, mi, sec);
      } else if (dd >= 1 && dd <= 12) {
        d = new Date(yy, dd - 1, mm, hh, mi, sec);
      }
      if (d && isNaN(d.getTime())) d = null;
    }
    // 2) fallback: ISO or other formats new Date() handles reliably
    if (!d) {
      var d2 = new Date(s);
      if (!isNaN(d2.getTime())) d = d2;
    }
  }

  // sanity guard: a submission can never be in the future.
  // If it is, day/month were swapped somewhere upstream — swap back if valid.
  if (d) {
    var tomorrow = new Date(Date.now() + 86400000);
    if (d.getTime() > tomorrow.getTime()) {
      var day = d.getDate(), mon = d.getMonth() + 1;
      if (mon <= 12 && day <= 12 && day !== mon) {
        var swapped = new Date(d.getFullYear(), day - 1, mon,
                               d.getHours(), d.getMinutes(), d.getSeconds());
        if (!isNaN(swapped.getTime()) && swapped.getTime() <= tomorrow.getTime()) {
          d = swapped;
        }
      }
    }
  }

  return d;
}

function profStreak_(sortedDays) {
  if (!sortedDays.length) return 0;
  var today = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd');
  var yest = Utilities.formatDate(new Date(Date.now() - 86400000), 'Asia/Kolkata', 'yyyy-MM-dd');
  var lastDay = sortedDays[sortedDays.length - 1];
  if (lastDay !== today && lastDay !== yest) return 0; // streak dead
  var streak = 1;
  for (var i = sortedDays.length - 1; i > 0; i--) {
    var cur = new Date(sortedDays[i] + 'T00:00:00');
    var prev = new Date(sortedDays[i - 1] + 'T00:00:00');
    if ((cur - prev) === 86400000) streak++;
    else break;
  }
  return streak;
}

// ════════════════════════════════════════════════════════════════════
// v10.5 — GO GETTERS WHITELIST (restricted-access tests)
//
// CALL:  GET {EXEC_URL}?mode=gogetter&pin=STU0001234567&batch=A2704
// Checks the GoGetters_Whitelist tab:
//   Col A = allowed batches (whole batch gets access)
//   Col B = extra PINs (individuals from non-approved batches)
// A student passes if EITHER their batch is in Col A OR their PIN
// (digit-normalized, same rule as profile) is in Col B.
// ADMIN_PINS always pass. Missing tab or any error → FAIL CLOSED.
// Returns: { status, allowed: true|false, via: 'batch'|'pin'|'admin' }
// ════════════════════════════════════════════════════════════════════

var GOGETTER_TAB = 'GoGetters_Whitelist';

function handleGoGetterCheck(e) {
  try {
    var rawPin = (e.parameter.pin   || '').toString().trim().toUpperCase();
    var batch  = (e.parameter.batch || '').toString().trim();
    var pinKey = profNormPin_(rawPin);   // digits only, no leading zeros

    if (!pinKey) {
      return jsonpOut(e, { status: 'error', allowed: false, message: 'pin required' });
    }

    // Admin PINs always pass — lets you test the page without whitelisting yourself
    if (ADMIN_PINS.indexOf(rawPin) !== -1) {
      return jsonpOut(e, { status: 'success', allowed: true, via: 'admin' });
    }

    var ss    = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(GOGETTER_TAB);

    // Tab missing → FAIL CLOSED. Nobody gets in until the tab exists.
    if (!sheet) {
      return jsonpOut(e, { status: 'success', allowed: false, reason: 'whitelist_tab_missing' });
    }

    var data = sheet.getDataRange().getValues();

    for (var i = 1; i < data.length; i++) {                      // skip header row
      var wlBatch = (data[i][0] || '').toString().trim();        // Col A
      var wlPin   = profNormPin_((data[i][1] || '').toString()); // Col B

      // Batch match (case-insensitive)
      if (wlBatch && batch && wlBatch.toUpperCase() === batch.toUpperCase()) {
        return jsonpOut(e, { status: 'success', allowed: true, via: 'batch' });
      }
      // PIN match (works with or without STU/IMS prefix)
      if (wlPin && wlPin === pinKey) {
        return jsonpOut(e, { status: 'success', allowed: true, via: 'pin' });
      }
    }

    return jsonpOut(e, { status: 'success', allowed: false });

  } catch (err) {
    // Any error → FAIL CLOSED
    return jsonpOut(e, { status: 'error', allowed: false, message: err.toString() });
  }
}

// ════════════════════════════════════════════════════════════════════
// v10.6 — USAGE PINGS + STUDENT DASHBOARD
//
// (1) PING — fire-and-forget from index.html and every test file:
//     GET {EXEC_URL}?action=ping&type=visit|open&page=...&pin=...
//     Appends one row to the Usage_Log tab (auto-created).
//     Funnel: type=visit (homepage) → type=open (test page) →
//     submission (already in All Responses). Never throws.
//
// (2) DASHBOARD — dashboard.html calls:
//     GET {EXEC_URL}?action=getStudentData&pin=STU0001234567
//     PIN matching is digit-normalized (profNormPin_), same rule as
//     profile/whitelist, so STU prefix and leading zeros don't matter.
//     Returns { ok:true, rows:[ parseRow objects ] }. Admin PINs
//     excluded. JSONP supported via &callback= (same as profile).
// ════════════════════════════════════════════════════════════════════

var USAGE_TAB = 'Usage_Log';

function handlePing(e) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(USAGE_TAB);
    if (!sheet) {
      sheet = ss.insertSheet(USAGE_TAB);
      sheet.appendRow(['Timestamp', 'Type', 'Page', 'PIN', 'SID', 'Ref']);
      sheet.getRange(1, 1, 1, 6).setFontWeight('bold');
      sheet.setFrozenRows(1);
      sheet.setColumnWidth(1, 160);
      sheet.setColumnWidth(3, 300);
    }
    var p = e.parameter || {};
    sheet.appendRow([
      new Date(),                                   // server timestamp (v10.4 rule)
      (p.type || '').toString().slice(0, 30),
      (p.page || '').toString().slice(0, 150),
      (p.pin  || '').toString().trim().toUpperCase().slice(0, 30),
      (p.sid  || '').toString().slice(0, 40),                    // v10.7 session id
      (p.ref  || '').toString().slice(0, 150)                    // v10.7 referrer / source
    ]);
  } catch (err) { /* pings must never throw */ }
  return ContentService.createTextOutput('ok')
    .setMimeType(ContentService.MimeType.TEXT);
}

function handleGetStudentData(e) {
  try {
    var rawPin = (e.parameter.pin || '').toString().trim().toUpperCase();
    var pinKey = profNormPin_(rawPin);
    if (!pinKey) {
      return jsonpOut(e, { ok: false, error: 'pin required' });
    }
    if (ADMIN_PINS.indexOf(rawPin) !== -1) {
      return jsonpOut(e, { ok: false, error: 'use admin path for admin PINs' });
    }

    var ss    = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName('All Responses');
    if (!sheet) {
      return jsonpOut(e, { ok: false, error: 'All Responses tab not found' });
    }

    var data = sheet.getDataRange().getValues();
    var rows = [];
    for (var i = 1; i < data.length; i++) {
      var rowPinRaw = (data[i][3] || '').toString().trim().toUpperCase();
      if (ADMIN_PINS.indexOf(rowPinRaw) !== -1) continue;
      if (profNormPin_(rowPinRaw) !== pinKey) continue;
      var entry = parseRow(data[i]);
      if (entry) rows.push(entry);
    }

    return jsonpOut(e, { ok: true, pin: rawPin, rows: rows });

  } catch (err) {
    return jsonpOut(e, { ok: false, error: err.toString() });
  }
}

// ════════════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════════════
// v10.7 — ANALYTICS ROUTES (admin only)
// ════════════════════════════════════════════════════════════════════
function isAdminReq_(e) {
  var pin = ((e.parameter && e.parameter.pin) || '').toString().trim().toUpperCase();
  return ADMIN_PINS.indexOf(pin) !== -1;
}

// action=getAnalytics&pin=<ADMIN PIN>[&callback=fn]
// Every All Responses row, parsed. Admin rows excluded.
function handleGetAnalytics(e) {
  try {
    if (!isAdminReq_(e)) return jsonpOut(e, { ok: false, error: 'admin pin required' });
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName('All Responses');
    if (!sheet) return jsonpOut(e, { ok: false, error: 'All Responses tab not found' });
    var data = sheet.getDataRange().getValues();
    var out = [];
    for (var i = 1; i < data.length; i++) {
      var entry = parseRow(data[i]);
      if (!entry) continue;
      if (ADMIN_PINS.indexOf(entry.pin) !== -1 || entry.batch === 'Admin') continue;
      entry.row = i + 1;
      out.push(entry);
    }
    return jsonpOut(e, { ok: true, generatedAt: new Date().toISOString(), count: out.length, rows: out });
  } catch (err) {
    return jsonpOut(e, { ok: false, error: err.toString() });
  }
}

// action=getUsage&pin=<ADMIN PIN>[&callback=fn]
function handleGetUsage(e) {
  try {
    if (!isAdminReq_(e)) return jsonpOut(e, { ok: false, error: 'admin pin required' });
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(USAGE_TAB);
    if (!sheet) return jsonpOut(e, { ok: true, count: 0, rows: [] });
    var data = sheet.getDataRange().getValues();
    var out = [];
    for (var i = 1; i < data.length; i++) {
      var r = data[i];
      out.push({
        tsIso: (r[0] instanceof Date) ? r[0].toISOString() : String(r[0] || ''),
        type:  String(r[1] || ''),
        page:  String(r[2] || ''),
        pin:   String(r[3] || ''),
        sid:   String(r[4] || ''),
        ref:   String(r[5] || '')
      });
    }
    return jsonpOut(e, { ok: true, generatedAt: new Date().toISOString(), count: out.length, rows: out });
  } catch (err) {
    return jsonpOut(e, { ok: false, error: err.toString() });
  }
}
