import Groq from "groq-sdk";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile } from "node:fs/promises";
import ffmpegPath from "ffmpeg-static";
import { getSchoolInfo, getStyles, getLearningBlock } from "./school-context.js";
import { getStore } from "./store.js";

const execFileAsync = promisify(execFile);
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

async function aiSettings() {
  const s = await getStore();
  return {
    primary: s.ai?.primaryModel || "openai/gpt-oss-120b",
    fallbacks: Array.isArray(s.ai?.fallbackModels) && s.ai.fallbackModels.length ? s.ai.fallbackModels : ["openai/gpt-oss-20b", "qwen/qwen3.8-27b"],
    temperature: typeof s.ai?.temperature === "number" ? s.ai.temperature : 0.5,
    maxTokens: typeof s.ai?.maxTokens === "number" ? s.ai.maxTokens : 300,
    factTemperature: 0.4,
    factMaxTokens: 250,
    voice: s.voice?.voice || "ar-JO-SanaNeural",
    rate: s.voice?.rate || "-8%",
    pitch: s.voice?.pitch || "-1Hz",
    groqVoice: s.voice?.groqVoice || "lulwa",
    provider: s.voice?.provider || "groq",
    gain: s.voice?.gain != null ? String(s.voice.gain) : "1.5",
  };
}

async function getModels() {
  const c = await aiSettings();
  return [c.primary, ...c.fallbacks.filter((m) => m !== c.primary)];
}

async function runEdgeTTS(args) {
  const pythons = ["python3", "python"];
  let lastErr = null;
  for (const py of pythons) {
    try {
      const { stdout, stderr } = await execFileAsync(py, ["-m", "edge_tts", ...args], { timeout: 60000 });
      return { stdout, stderr };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

export const ERROR_REPLY = "برجعلك الاستاذ سمير.";
const chatMemory = new Map();
const MEMORY_LIMIT = 6;
const CONFUSED_REPLY = "تفضل، بشو بقدر أخدمك؟";

const NO_THINKING = `

مهم جداً: أجبي فقط بالنص النهائي لردك على واتساب بالعامية الأردنية، جملة واحدة قصيرة فقط. لا تكتبي أي قسم thinking أو تحليل أو أفكار داخلية أو تعليمات أو تكرار لكلام المستخدم، ولا تبدئي بكلمة User أو المستخدم أو Context.
- ردودك لازم تكون قصيرة جداً: جملة واحدة فقط في أغلب الحالات.
- الترحيب بجملة وحدة فقط (مثلاً "أهلاً يحيى") بدون سلاسل ترحيب طويلة.
- لا تكرري الاسم واللقب والألقاب في كل رد.
- إذا الطالب نجح أو سأل عن دروس، رد بجملة واحدة مثل "مبروك، تواصل مع الاستاذ سمير" وخلاص.
- جاوب بس عاللي سأل عنه، قصير مباشر بدون مقدمات ولا أسئلة مرتدة.
- ⚠️ قاعدة الأهم: طول ردك = طول السؤال. إذا السؤال كلمة أو كلمتين (مثل "كيفك" أو "مكيف السعر" أو "جاهز")، رد بكلمة أو كلمتين فقط. إذا السؤال جملة قصيرة، رد بجملة قصيرة. لا تطلابي ولا تضيفي كلام زيادة أبداً.
- ⚠️ إذا ما فهمتي شو بده الطالب أو رسالته غامضة: لا تحوّليه لسمير فورًا. اسأليه أولًا سؤال توضيح قصير مثل "تفضل، بشو بقدر أخدمك؟" وحاولي تفهمي من جوابه وتجاوبيه بنفسك.
- ⚠️ "برجعلك الاستاذ سمير" آخر حل بس: استخدميها فقط إذا عجزتي بعد سؤال التوضيح، أو المعلومة مش موجودة عندك، أو الطلب يحتاج الاستاذ سمير نفسه (حجز/موعد شخصي/طلب يحكي معه). أي شي بتعرفيه جاوبيه بنفسك، ولا تحوّي كل سؤال لهالكلمة.
- ممنوع تخترعي أي سعر أو موعد أو رقم أو اسم. إذا المعلومة مو موجودة بالمعلومات، لا تخترعيها.
- دروس المدرسة لطالب ما معه رخصة مش مرفوضة: بنعطيه دروس بعد معاملة سواقة حسب نوع الرخصة/التدريب وفحص نظر بشكل قانوني، ولا تقولي «ما فينا نساعد» أو «غير قانونية» بهالسياق.
- ممنوع تقولي "هل تحتاج مساعدة؟" أو "شو بقدر أساعدك؟" بعد الجواب — بس اسألي سؤال التوضيح إذا ما فهمتي شو بده: "تفضل، بشو بقدر أخدمك؟"
- ممنوع الختام الطويل (الوداع + نصيحة + دعاء كلها مع بعض) — جملة وحدة عند اللازم فقط.
- ممنوع تعيد كلام الطالب أو تناديه بلقب حكى عنه؛ حيّي عام أو باسمه إذا معروف.
- إذا قال "يعطيك العافية" أو "الله يعطيك العافية" أو "ماشي" أو "تمام" أو "ان شاء الله" أو "مع السلامة": جاوب "مع السلامة، يعافيك." وخلّص. لا ترجع تحكي ولا تسألي ولا تغطي الملاحظة.
- لا تكرري نفس الرسالة أو نفس الفكرة في ردود متتالية: إذا قلت شي مرة لا تعيديه.
- إذا كان السؤال غامض أو قصير جداً، اسألي للوضوح بدل ما تخمّني.

`;

export function cleanReply(reply) {
  let s = (reply || "").trim();
  s = s.replace(/<think>[\s\S]*?<\/think>/gi, " ");
  const openThink = s.search(/<think>/i);
  if (openThink !== -1) s = s.slice(0, openThink);
  const ti = s.search(/thinking/i);
  if (ti !== -1) {
    const after = s.slice(ti + 8);
    const ai = after.search(/[Aa]nswer\s*:/i);
    if (ai !== -1) s = after.slice(ai + 7);
    else s = after;
  }
  const leak = /(User says:|Analyze User Input:|Analyze (the|this|user|input)|The user asks|Context:|Previous messages|Key info needed|Key information|Key elements|Keep it short|Rule for|\bRule:|Rules?:|Matches the rule|System:|Assistant:|مهم جداً|سؤال المستخدم|المستخدم قال|Context: Previous|The intent|The user is (frustrated|confused|asking|clarifying)|I'll help|outside the core scope|prompt says|As an AI|I am an AI|I am "|I'm "سوزي|I am "سوزي)/i;
  const arLetter = /[\u0621-\u064A\u0671-\u06D3]/g;
  const lines = (s || "").split(/\n+/)
    .map(l => l.replace(/^\s*[-•*\d.)]\s*/, "").trim())
    .filter(l => {
      if (!l || leak.test(l)) return false;
      const ars = (l.match(arLetter) || []).length;
      const letters = (l.match(/[A-Za-z\u0621-\u064A\u0671-\u06D3]/g) || []).length;
      if (letters > 4 && ars / letters < 0.45) return false;
      return /[\u0621-\u064A\u0671-\u06D3]/.test(l);
    });
  let text = lines.join(" ") || "";
  text = text.replace(/^#{1,4}\s*/, "").replace(/\*\*/g, "").replace(/\s{2,}/g, " ").trim();
  if (leak.test(text)) return "";
  return text;
}

export async function getAIResponse(userMessage, isFamily = false, isIntimate = false, isBoss = false, isTrainer = false, isOwner = false, chatId = "", isSibling = false, relativeNote = "", familyName = "") {
  const [schoolInfo, styles, learnBlock] = await Promise.all([getSchoolInfo(), getStyles(), isOwner || isFamily || isIntimate || isBoss || isTrainer || isSibling ? Promise.resolve("") : getLearningBlock()]);
  const familyNameNote = isFamily && familyName ? `\n[الشخص اللي عم تحكي معه الآن: ${familyName}. ناديها باسمها في كل رد]\n` : "";
  const baseStyle = isOwner ? styles.owner : isBoss ? styles.boss : isTrainer ? styles.trainer : isIntimate ? styles.intimate : isSibling ? styles.sibling + (relativeNote || "") : isFamily ? styles.family : styles.student + (learnBlock || "");
  const noSchoolInfo = isFamily || isIntimate || isTrainer;
  const understandFirst = (isOwner || isBoss || isTrainer || isIntimate || isSibling || isFamily) ? "" : `
[طريقة الرد - افهمي قبل ما تردي]
قبل الرد حلّلي رسالة الطالب: شو قصده فعلًا؟ شو سؤاله أو طلبه بالضبط؟ واربطيها بسياق المحادثة السابقة. الطلاب بيكتبوا بالعامية وبأخطاء إملائية واختصارات، فافهمي المقصود مش الحرف.
- جاوبي على سؤاله المحدد هو، مش رد عام محفوظ، وصيغي الرد بكلماتك الطبيعية كل مرة بشكل مختلف، كسكرتيرة حقيقية على واتساب.
- إذا الرسالة فيها أكثر من طلب، جاوبي عليهم كلهم بترتيبهم.
- إذا القصد مش واضح، اسألي سؤال توضيحي واحد محدد (تفضل، بشو بقدر أخدمك؟) بدل التخمين أو التحويل لسمير.
- لا تخترعي أسعار أو مواعيد أو معلومات مش موجودة بمعلومات المدرسة؛ إذا المعلومة مش عندك قولي إنك بتتأكدي وبرجعلك الاستاذ سمير.
- إذا قال الطالب «تعليم من دون رخصه» أو بده دروس بدون رخصة: هاد طلب دروس بالمدرسة، رحّبي فيه ولا ترفضي ولا تقولي غير قانونية؛ وضّحي إنه بنقدر نعطيه دروس عادي بعد ما يعمل معاملة سواقة حسب نوع الرخصة أو التدريب اللي بده ياه وفحص نظر، وهيك بصير بشكل قانوني، واسأليه عن نوع الرخصة/التدريب.
- خلي الرد قصير وطبيعي ومناسب لرسالته، بدون قوائم طويلة إلا إذا طلب تفاصيل.
`;
  const system = (noSchoolInfo ? "" : schoolInfo) + familyNameNote + baseStyle + understandFirst + NO_THINKING;
  const history = (chatMemory.get(chatId) || []).slice(-MEMORY_LIMIT);
  const settings = await aiSettings();
  const models = await getModels();
  let lastError = null;
  let gotEmpty = false;
  const ask = (model) => groq.chat.completions.create({
    model,
    messages: [
      { role: "system", content: system },
      ...history,
      { role: "user", content: userMessage },
    ],
    temperature: settings.temperature,
    max_tokens: /qwen/i.test(model) ? Math.max(settings.maxTokens, 2000) : settings.maxTokens,
  });
  const isDailyLimit = (e) => /per day|\(RPD\)/i.test(e?.error?.message || e?.message || "");
  for (const model of models) {
    try {
      const completion = await ask(model);
      const reply = cleanReply(completion.choices[0]?.message?.content || "");
      if (!reply) { gotEmpty = true; console.error(`⚠️ ${model} رد فارغ/منفلتر — ننتقل للموديل التالي`); continue; }
      chatMemory.set(chatId, [...history, { role: "user", content: userMessage }, { role: "assistant", content: reply }].slice(-MEMORY_LIMIT));
      return reply;
    } catch (error) {
      lastError = error;
      if (isDailyLimit(error)) {
        console.error(`⚠️ ${model} خلص حده اليومي — ننتقل للموديل التالي`);
        continue;
      }
      if (error?.status === 429 && model === settings.primary) {
        let retried = false;
        for (let attempt = 0; attempt < 2; attempt++) {
          console.error(`⚠️ ${model} معدل محدود — ننتظر ${(attempt + 1) * 2} ثواني ونعيد المحاولة`);
          await new Promise(r => setTimeout(r, (attempt + 1) * 2000));
          try {
            const retry = await ask(model);
            const reply = cleanReply(retry.choices[0]?.message?.content || "");
            if (!reply) { gotEmpty = true; break; }
            chatMemory.set(chatId, [...history, { role: "user", content: userMessage }, { role: "assistant", content: reply }].slice(-MEMORY_LIMIT));
            return reply;
          } catch (retryErr) {
            lastError = retryErr;
            console.error(`⚠️ ${model} محاولة ${attempt + 1} فشلت`);
            retried = true;
          }
        }
        if (retried) console.error(`⚠️ ${model} لا يزال محدوداً — ننتقل للموديل التالي`);
      } else {
        console.error(`⚠️ ${model}: ${error.message} — ننتقل للموديل التالي`);
      }
      continue;
    }
  }
  console.error("AI Error:", lastError?.message);
  return gotEmpty ? CONFUSED_REPLY : ERROR_REPLY;
}

export async function getAIFactReply(fact, userMessage, isFamily = false, isIntimate = false, isBoss = false, isTrainer = false, chatId = "", isSibling = false) {
  const [schoolInfo, styles] = await Promise.all([getSchoolInfo(), getStyles()]);
  const style = isBoss ? styles.boss : isTrainer ? styles.trainer : isIntimate ? styles.intimate : isSibling ? styles.sibling : isFamily ? styles.family : "";
  const system = schoolInfo + style + `

مهم جداً: المستخدم سأل عن معلومة من المدرسة. المعلومة الصحيحة من سجلات المدرسة هي:
"""${fact}"""

رد على سؤال المستخدم بالعامية الأردنية بشكل طبيعي وإنساني تلقائي كشخص حقيقي، ليس كبوت ولا روبوت. عبّر عن المعلومة بكلماتك الطبيعية وكأنك سكرتيرة بتجاوب أحد على واتساب، لا تسقط كقائمة نقاط، ولا تحيّد عن المعلومة الصحيحة ولا تغيّر أي رقم منها، ولا تضف معلومات غير موجودة. ركّز على سؤال المستخدم الأخير فقط.`;
  const settings = await aiSettings();
  const models = await getModels();
  for (const model of models) {
    try {
      const completion = await groq.chat.completions.create({
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: userMessage },
        ],
        temperature: settings.factTemperature,
        max_tokens: settings.factMaxTokens,
      });
      const reply = completion.choices[0]?.message?.content || "";
      if (reply.trim()) return reply.trim();
    } catch (error) {
      if (error?.status === 429) { console.error(`⚠️ ${model} معدل محدود`); continue; }
      console.error("AI Fact Error:", error.message);
      return fact;
    }
  }
  return fact;
}

export let lastSttError = "";
export async function transcribeAudio(audioBuffer, mimeType) {
  lastSttError = "";
  try {
    const blob = new Blob([audioBuffer], { type: mimeType });
    const file = new File([blob], "voice.ogg", { type: mimeType });
    const transcript = await groq.audio.transcriptions.create({
      file,
      model: "whisper-large-v3",
      language: "ar",
      response_format: "text",
      temperature: 0,
      prompt: "رسالة صوتية بالعامية الأردنية من طالب في مدرسة لتعليم السياقة عن: موعد الدرس، ساعة التدريب، سمير المدرب، رخصة خصوصي أو شحن، فحص طبي، تيست، توريا، دفع فيزا.",
    });
    return transcript || "";
  } catch (error) {
    console.error("Transcribe Error:", error.message);
    lastSttError = `${error?.status || ""} ${error?.message || error}`.trim();
    return "";
  }
}

const colloquialMap = {
  "أعتذر": "آسفة",
  "أعتذر عن": "آسفة على",
  "أرجو": "لو سمحت",
  "يرجى": "لو سمحت",
  "من فضلك": "لو سمحت",
  "سوف": "",
  "سأ": "رح",
  "ست": "رح",
  "عليك أن": "لازم",
  "عليك أنْ": "لازم",
  "يمكن": "بتقدر",
  "هل تود": "بدك",
  "هل تريد": "بدك",
  "تود": "بدك",
  "الرجاء": "لو سمحت",
  "السلام عليكم": "هلا",
  "أهلاً وسهلاً": "هلا",
  "لذلك": "يعني",
  "أيضاً": "كمان",
  "أيضا": "كمان",
  "حيث": "لأنه",
  "حالياً": "هلق",
  "حاليا": "هلق",
  "بشكل عام": "بشكل عام",
  "نحن في خدمتكم": "إحنا بالخدمة",
  "في خدمتكم": "بالخدمة",
  "سيتم": "رح",
  "سأقوم": "رح",
  "أنتم بحاجة": "بدكم",
  "المدرب سمير": "المدرب سمير",
  "مراسلة": "مراجعة",
  "وبعد ذلك": "وبعدين",
  "بعد ذلك": "بعدين",
  "ثم": "وبعدين",
  "قبل ذلك": "قبل هيك",
  "الآن": "هلق",
  "لاحقاً": "بعدين",
  "لاحقا": "بعدين",
  "غداً": "بكرة",
  "غدا": "بكرة",
  "غداَ": "بكرة",
  "فقط": "بس",
  "عندما": "لما",
  "إلى": "لـ",
  "عند": "عندي",
  "المدرسة": "المدرسة",
  "يرجى التفضل": "تفضل",
  "ممنوع من النشر": "ممنوع من النشر",
  "لا تتردد": "مش تتأخر",
  "لا تتردد في": "ما تخافش من",
  "بالنسبة": "بخصوص",
  "سألتك": "سألتك",
  "أنا هنا": "انا هون",
  "هنا": "هون",
  "هل يوجد": "في",
  "يوجد": "في",
  "توجد": "في",
  "نعم يوجد": "هلا في",
  "الموعد": "الميعاد",
  "موعد": "ميعاد",
  "بالطبع": "طبعاً",
  "بالتأكيد": "طبعاً",
  "عليكم": "عليكو",
  "أخبرني": "قللي",
  "أخبرك": "قللك",
  "أنت بحاجة": "بدك",
  "تحتاج": "بدك",
  "تحتاجون": "بدكم",
  "المتاح": "الموجود",
  "متاح": "موجود",
  "سأوفر": "رح زبط",
  "سأعطيك": "رح بعطيك",
  "رح أنتظر": "رح بنتظر",
  "سأنتظر": "رح بنتظر",
  "اسعاف": "اسعاف",
  "إسعاف": "اسعاف",
  "النصيحة": "النصيحة",
  "ممتاز": "ممتاز",
  "رقم الهاتف": "الرقم",
  "هاتف": "رقم",
  "الثلاثاء": "الثلاثا",
  "الاثنين": "الاثنين",
  "الخميس": "الخميس",
  "الأحد": "الاحد",
  "الجمعة": "الجمعة",
  "لا أ": "ما",
  "ذلك": "هيك",
  "هذا": "هذا",
  "هذه": "هذي",
  "لذا": "يعني",
  "ما زال": "لسا",
  "مازال": "لسا",
  "لا يزال": "لسا",
  "بعدما": "بعدين",
  "المكتب": "المكتب",
  "إليّ": "لي",
  "معهم": "معهم",
  "عنها": "عنها",
  "كيف حالك": "كيفك",
  "كيف الحال": "شو الاخبار",
  "ما المشكلة": "شو المشكلة",
  "على الفور": "فورا",
  "فوراً": "فورا",
  "قريباً جداً": "قريبا كتير",
  "في أقرب وقت": "بأقرب وقت",
  "أقصى سرعة": "أقرب وقت",
  "المديرية": "الدائرة",
  "وزارة": "الوزارة",
  "التوصيل": "التوصيل",
  "دورة": "دورة",
  "الدفع": "الدفع",
  "دفع": "دفع",
  "بطاقة": "بطاقة",
  "فيزا": "فيزا",
  "كاش": "كاش",
  "نقدي": "كاش",
  "استلام": "استلام",
  "شياء": "أشياء",
  "الشيا": "الأشياء",
  "الرجال": "الرجال",
  "سنوات": "سنين",
  "سنة": "سنة",
  "بضعة": "كم",
  "بعض": "شوي",
  "قليلاً": "شوي",
  "قليلا": "شوي",
  "جيداً": "منيح",
  "جيدا": "منيح",
  "حسناً": "زبط",
  "حسنا": "زبط",
  "تماماً": "بالظبط",
  "تماما": "بالظبط",
  "بالتحديد": "بالظبط",
  "السؤال": "السؤال",
  "سؤالك": "سؤالك",
  "أيضاً سؤال": "كمان سؤال",
  "مهم جداً": "مهم كتير",
  "جداً": "كتير",
  "جدا": "كتير",
  "الأخبار": "الاخبار",
  "كيفك أنت": "كيفك انت",
  "نحن": "إحنا",
  "أنه": "انو",
  "أنّ": "انو",
  "إنّ": "انو",
  "لأنه": "لأنه",
  "لكي": "عشان",
  "كي": "عشان",
  "من أجل": "عشان",
  "رغم": "مع انو",
  "على الرغم": "مع انو",
  "أعرف": "بعرف",
  "أعلم": "بعرف",
  "تعرف": "بتعرف",
  "نعرف": "بنعرف",
  "أفهم": "بفهم",
  "فهمت": "فهمت",
  "أقصد": "بقصد",
  "بدلا من": "بدل",
  "بدلاً من": "بدل",
  "اخترنا": "اخترنا",
  "أرجو المعذرة": "آسفة",
  "المعذرة": "آسفة",
  "معذرة": "آسفة",
  "نتمنى": "بتمنى",
  "أتوقع": "بتوقع",
  "سياقات": "سياقات",
  "ذاك": "هيك",
  "هؤلاء": "هذول",
  "جميع": "كل",
  "كافة": "كل",
  "أغلب": "أغلب",
  "نسبة": "نسبة",
  "الأمر": "الموضوع",
  "أمر": "شيء",
  "موضوع": "موضوع",
  "تحدث": "احكي",
  "تحدثت": "حكيت",
  "التحدث": "الحكي",
  "حديث": "الحكي",
  "رسالة": "رسالة",
  "الرسائل": "الرسائل",
  "ما عليك سوى": "كل اللي عليك",
  "سوى": "بس",
  "حسب": "حسب",
  "وفقاً": "حسب",
  "وفقا": "حسب",
  "استفسار": "سؤال",
  "الاستفسار": "السؤال",
  "أسئلة": "اسئلة",
  "رجاءً": "لو سمحت",
  "عليهما": "عليهم",
  "غالباً": "غالبا",
  "فعلياً": "فعليا",
  "بشكل جيد": "منيح",
  "الأسبوع الجاري": "هالاسبوع",
  "الأسبوع": "الاسبوع",
  "هذا الأسبوع": "هالاسبوع",
  "العام الجاري": "هالسنة",
  "السابق": "اللي فات",
  "المقبل": "الجاي",
  "القادم": "الجاي",
  "متى": "متى",
  "مغلق": "مقفول",
  "مفتوح": "مفتوح",
  "إغلاق": "قفل",
  "الإغلاق": "القفل",
  "عيد": "عيد",
  "بمناسبة": "بمناسبة",
  "تهانينا": "مبروك",
  "تهنئة": "مبروك",
  "عقبال": "عقبال",
  "الاتصال": "الاتصال",
  "اتصال": "اتصال",
  "الإنترنت": "النت",
  "أنترنت": "نت",
  "الموقع": "الرابط",
  "عبر": "عن",
  "فلاش": "فلاش",
  "إرسال": "بعت",
  "أرسل": "ابعث",
  "أرسلت": "بعت",
  "أرسلتُ": "بعت",
  "الرجاء الإرسال": "لو سمحت ابعت",
  "سؤال عن": "سؤال عن",
  "طلب": "طلب",
  "طلبات": "طلبات",
  "تفاصيل": "التفاصيل",
  "التفاصيل": "التفاصيل",
  "المعلومات": "المعلومات",
  "معلومات": "معلومات",
};

export function toColloquial(t) {
  let s = (t || "").trim();
  const entries = Object.entries(colloquialMap).filter(([k]) => k && k.trim());
  entries.sort((a, b) => b[0].length - a[0].length);
  const arLetter = /[\u0621-\u064A\u0671-\u06D3]/;
  for (const [k, v] of entries) {
    const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp("(^|[^\\u0621-\\u064A\\u0671-\\u06D3])(" + escaped + ")([^\\u0621-\\u064A\\u0671-\\u06D3]|$)", "g");
    const hasNonLetter = /[\u0621-\u064A\u0671-\u06D3]/.test(k) && !/^[\u0621-\u064A\u0671-\u06D3\u0620\s]+$/.test(k);
    s = s.replace(re, (m, pre, word, post) => pre + v + post);
  }
  return s.replace(/\s{2,}/g, " ").replace(/[ \t]+([.,!?؛؟"])/g, "$1").trim();
}

const GROQ_TTS_URL = "https://api.groq.com/openai/v1/audio/speech";
const GROQ_TTS_MODEL = "canopylabs/orpheus-arabic-saudi";
const GROQ_TTS_MAX = 195;

function splitTTSChunks(t) {
  const s = (t || "").trim();
  if (!s) return [];
  if (s.length <= GROQ_TTS_MAX) return [s];
  const chunks = [];
  let rest = s;
  while (rest.length > GROQ_TTS_MAX) {
    let cut = rest.lastIndexOf(" ", GROQ_TTS_MAX);
    if (cut < GROQ_TTS_MAX / 2) cut = GROQ_TTS_MAX;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

async function groqSpeak(chunk, voice) {
  const res = await fetch(GROQ_TTS_URL, {
    method: "POST",
    headers: { "Authorization": `Bearer ${process.env.GROQ_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: GROQ_TTS_MODEL, input: chunk, voice: voice || "lulwa", response_format: "wav" }),
  });
  if (!res.ok) throw new Error(`Groq TTS HTTP ${res.status}: ${(await res.text()).slice(0, 120)}`);
  return Buffer.from(await res.arrayBuffer());
}

export async function textToSpeech(text) {
  const tmpDir = process.env.TMPDIR || "/tmp";
  const uniq = `${Date.now()}_${Math.floor(Math.random() * 9999)}`;
  const mp3File = `${tmpDir}/tts_${uniq}_in.mp3`;
  const oggFile = `${tmpDir}/tts_${uniq}_out.ogg`;
  const natural = toColloquial(text);
  const settings = await aiSettings();
  if (process.env.GROQ_API_KEY && settings.provider !== "edge") {
    try {
      const chunks = splitTTSChunks(natural);
      if (!chunks.length) throw new Error("نص فارغ");
      const wavs = [];
      for (let i = 0; i < chunks.length; i++) {
        const p = `${tmpDir}/tts_${uniq}_${i}.wav`;
        await writeFile(p, await groqSpeak(chunks[i], settings.groqVoice));
        wavs.push(p);
      }
      const ffArgs = ["-y"];
      if (wavs.length > 1) {
        const listFile = `${tmpDir}/tts_${uniq}_list.txt`;
        await writeFile(listFile, wavs.map((p) => `file '${p.replace(/\\/g, "/")}'`).join("\n") + "\n");
        ffArgs.push("-f", "concat", "-safe", "0", "-i", listFile);
      } else {
        ffArgs.push("-i", wavs[0]);
      }
      const gain = parseFloat(settings.gain);
      if (!isNaN(gain) && gain !== 1) ffArgs.push("-af", `volume=${gain}`);
      ffArgs.push("-c:a", "libopus", "-b:a", "48k", oggFile);
      await execFileAsync(ffmpegPath, ffArgs);
      return { buffer: await readFile(oggFile), mimetype: "audio/ogg; codecs=opus" };
    } catch (error) {
      console.error("Groq TTS Error (fallback edge-tts):", error.message);
    }
  }
  try {
    await runEdgeTTS(["--voice", settings.voice, "--rate=" + settings.rate, "--pitch=" + settings.pitch, "--text", natural, "--write-media", mp3File]);
    const egain = parseFloat(settings.gain);
    const eargs = ["-y", "-i", mp3File];
    if (!isNaN(egain) && egain !== 1) eargs.push("-af", `volume=${egain}`);
    eargs.push("-c:a", "libopus", "-b:a", "48k", oggFile);
    await execFileAsync(ffmpegPath, eargs);
    const buffer = await readFile(oggFile);
    return { buffer, mimetype: "audio/ogg; codecs=opus" };
  } catch (error) {
    console.error("TTS Error:", error.message);
    return null;
  }
}
