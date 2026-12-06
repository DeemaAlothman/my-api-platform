import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import * as QRCode from 'qrcode';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const pino = require('pino');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');

// مجلد جلسة تسجيل الدخول (رمز QR) — لازم يكون مسار دائم (volume)، وإلا كل إعادة نشر
// بتحتاج مسح QR من جديد. المسار جاي من ARG/env، صفر قيمة افتراضية جوا الحاوية فقط
const AUTH_DIR = process.env.WHATSAPP_AUTH_DIR || path.join(process.cwd(), 'wa-auth');

// رمز الدولة الذي يحلّ محل الصفر في الأرقام المحلية. سوريا افتراضاً، ويُغيَّر
// بمتغيّر بيئة دون لمس الكود لو تغيّر بلد التشغيل
const DEFAULT_COUNTRY_CODE = process.env.WHATSAPP_COUNTRY_CODE || '963';

@Injectable()
export class BaileysClientService implements OnModuleInit {
  private readonly logger = new Logger(BaileysClientService.name);
  private sock: any = null;
  private currentQrDataUrl: string | null = null;
  private connected = false;
  // رقم الجيل: كل اتصال جديد يزيده، وأحداث أي اتصال أقدم تُتجاهَل — فلا يعيد اتصالٌ
  // قديمٌ أُغلق وصلَ نفسه بجانب الجديد.
  private generation = 0;
  // محاولات متتالية رُفضت فيها جلسةٌ فارغة — للتمهّل لا للتوقف
  private freshRejections = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;

  async onModuleInit() {
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    await this.connect();
  }

  /** يمسح محتوى مجلد الجلسة (لا المجلد: هو نقطة ربط volume، وحذفه يرمي EBUSY) */
  private clearSession() {
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    for (const entry of fs.readdirSync(AUTH_DIR)) {
      fs.rmSync(path.join(AUTH_DIR, entry), { recursive: true, force: true });
    }
  }

  private scheduleReconnect(ms: number, why: string) {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.logger.log(`WhatsApp reconnect in ${Math.round(ms / 1000)}s (${why})`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, ms);
  }

  private async connect() {
    const gen = ++this.generation;
    try {
      const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
      const hadSession = !!state?.creds?.me;
      const { version } = await fetchLatestBaileysVersion();
      if (gen !== this.generation) return; // بدأ اتصال أحدث خلال الانتظار
      this.logger.log(`WhatsApp connecting (${hadSession ? 'saved session' : 'fresh session — QR expected'})`);

      const sock = makeWASocket({
        auth: state,
        version,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
      });
      this.sock = sock;

      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('connection.update', async (update: any) => {
        if (gen !== this.generation) return; // حدثٌ من اتصال قديم
        const { connection, lastDisconnect, qr } = update;
        if (qr) {
          try {
            this.currentQrDataUrl = await QRCode.toDataURL(qr);
            this.freshRejections = 0;
            this.logger.log('WhatsApp QR ready — waiting for scan');
          } catch (err) {
            this.logger.error(`QR encode failed: ${(err as any)?.message}`);
          }
        }
        if (connection === 'open') {
          this.connected = true;
          this.currentQrDataUrl = null;
          this.freshRejections = 0;
          this.logger.log('WhatsApp connected');
        }
        if (connection === 'close') {
          this.connected = false;
          this.currentQrDataUrl = null;
          const statusCode = lastDisconnect?.error?.output?.statusCode;
          const loggedOut = statusCode === DisconnectReason.loggedOut;
          this.logger.warn(
            `WhatsApp connection closed (status=${statusCode ?? '-'}, loggedOut=${loggedOut}) — ${lastDisconnect?.error?.message ?? ''}`,
          );
          if (!loggedOut) {
            // انقطاع مؤقت — نعيد الوصل بنفس الجلسة
            this.scheduleReconnect(3_000, 'temporary disconnect');
            return;
          }
          // خرج الرقم (من الموبايل أو بزر الخروج) — الجلسة المحفوظة صارت بلا قيمة:
          // نمسحها ونعيد الاتصال بجلسة فارغة فيظهر QR جديد. إن رُفضت حتى الجلسة
          // الفارغة نتمهّل تدريجياً (حتى 5 دقائق) بدل حلقة سريعة.
          try { this.clearSession(); } catch (e: any) { this.logger.error(`clear session failed: ${e?.message}`); }
          if (!hadSession) this.freshRejections++;
          const delay = Math.min(5 * 60_000, 5_000 * 2 ** Math.min(this.freshRejections, 6));
          this.scheduleReconnect(delay, hadSession ? 'logged out — fresh session for a new QR' : `fresh session rejected x${this.freshRejections}`);
        }
      });
    } catch (err) {
      this.logger.error(`WhatsApp connect failed: ${(err as any)?.message}`);
      if (gen === this.generation) this.scheduleReconnect(15_000, 'connect failed');
    }
  }

  getStatus() {
    return { connected: this.connected, hasQrPending: !!this.currentQrDataUrl };
  }

  getQrDataUrl(): string | null {
    return this.currentQrDataUrl;
  }

  /**
   * يحوّل الرقم المخزَّن إلى الصيغة الدولية التي يطلبها واتساب.
   *
   * أرقام الموظفين مخزَّنة محلياً (0935813333)، وأخذ الأرقام كما هي كان ينتج
   * 0935813333@s.whatsapp.net — معرّفاً غير موجود. وواتساب لا يرفضه بل يبتلعه
   * بصمت، فيُسجَّل الإرسال ناجحاً ولا تصل الرسالة أبداً.
   *
   * القواعد: رقم يبدأ بـ + أو 00 دولي أصلاً، ورقم يبدأ بصفر محلي فيُستبدل صفره
   * برمز الدولة، وما عدا ذلك يُترك كما هو.
   */
  private toInternational(phone: string): string {
    const raw = phone.trim();
    const digits = raw.replace(/\D/g, '');
    if (!digits) return '';
    if (raw.startsWith('+')) return digits;
    if (digits.startsWith('00')) return digits.slice(2);
    if (digits.startsWith('0')) return `${DEFAULT_COUNTRY_CODE}${digits.slice(1)}`;
    // رقمٌ محلّي كُتب بلا صفرِه: تسعةُ أرقامٍ تبدأ بتسعة. لا يُترك كما هو، لأن ما
    // يبدأ به يُقرأ رمزَ دولةٍ أخرى — «91» للهند مثلاً — فيذهب النصُّ إلى رقمٍ
    // غريبٍ أو يَسقط. والطولُ هو ما يميّزه عن رقمٍ دوليٍّ كامل يبدأ بتسعة (963…).
    if (digits.length === 9 && digits.startsWith('9')) return `${DEFAULT_COUNTRY_CODE}${digits}`;
    return digits;
  }

  private toJid(phone: string): string {
    return `${this.toInternational(phone)}@s.whatsapp.net`;
  }

  async sendText(phone: string, text: string): Promise<void> {
    if (!this.sock || !this.connected) {
      throw new Error('WhatsApp غير متصل حالياً');
    }

    const msisdn = this.toInternational(phone);
    if (!msisdn || msisdn.length < 8) {
      throw new Error(`رقم غير صالح للإرسال: ${phone}`);
    }

    // التحقق من تسجيل الرقم على واتساب قبل الإرسال. بدونه يُبتلع الإرسال إلى رقم
    // غير مسجَّل بصمت ويُحتسب نجاحاً — وهو ما أخفى المشكلة أصلاً.
    try {
      const [found] = await this.sock.onWhatsApp(msisdn);
      if (!found?.exists) {
        throw new Error(`الرقم غير مسجَّل على واتساب: ${msisdn}`);
      }
      await this.sock.sendMessage(found.jid ?? this.toJid(phone), { text });
      return;
    } catch (err) {
      // فشل التحقق نفسه (لا نتيجة التحقق) لا يمنع المحاولة — نرسل على الصيغة المحسوبة
      if ((err as any)?.message?.includes('غير مسجَّل')) throw err;
      await this.sock.sendMessage(this.toJid(phone), { text });
    }
  }

  // فصل الرقم الحالي ومسح جلسته — بيحتاج مسح QR جديد بعدها. ما بيلمس أي بيانات
  // بقاعدة البيانات، بس ملفات جلسة واتساب المحلية (wa-auth)
  async logout(): Promise<void> {
    const old = this.sock;
    // قبل أي شيء: أحداث الاتصال القديم تُتجاهَل، وأي إعادة وصل مجدولة تُلغى — وإلا
    // أطلق إغلاقُه إعادةَ اتصالٍ تقطع على الاتصال الجديد وتمسح رمزه.
    this.generation++;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    try { old?.ev?.removeAllListeners?.('connection.update'); } catch { /* تجاهل */ }
    try {
      await old?.logout();
    } catch {
      /* تجاهل — الهدف الأساسي مسح الجلسة المحلية بكل الأحوال */
    }
    try { old?.end?.(undefined); } catch { /* تجاهل */ }
    this.connected = false;
    this.currentQrDataUrl = null;
    this.freshRejections = 0;
    try {
      this.clearSession();
    } catch (e: any) {
      this.logger.error(`clear session on logout failed: ${e?.message}`);
    }
    // QR جديد فوراً بجلسة فارغة، حتى لو تعذّر مسح ملف ما
    this.logger.log('WhatsApp manual logout — reconnecting with a fresh session');
    await this.connect();
  }
}
