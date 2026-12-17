import { Injectable } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { Request, Response } from 'express';
import { firstValueFrom } from 'rxjs';
import * as dns from 'dns';

// رفع وسائط التمارين وحده: فيديو حتى 500MB على إنترنت بطيء. بقية الرفع على حدودها المعتادة.
const EXERCISE_MEDIA_PATH = /^\/api\/v1\/patient-app\/exercises\/[^/]+\/media\/?$/;
const EXERCISE_MEDIA_MAX_MB = 500;
const MULTIPART_OVERHEAD = 1024 * 1024; // ترويسات multipart فوق حجم الملف نفسه
export const LONG_UPLOAD_TIMEOUT_MS = 30 * 60 * 1000;

interface ServiceConfig {
  url: string;
  prefix: string;
  noApiPrefix?: boolean; // true = لا يوجد /api/v1 في هذه الخدمة
}

@Injectable()
export class ProxyService {
  private services: Map<string, ServiceConfig> = new Map();

  constructor(private readonly http: HttpService) {
    // Service URLs من environment variables
    this.services.set('auth', {
      url: process.env.AUTH_SERVICE_URL || 'http://localhost:4001',
      prefix: '/auth',
    });

    this.services.set('users', {
      url: process.env.USERS_SERVICE_URL || 'http://localhost:4002',
      prefix: '/users',
    });

    this.services.set('leave', {
      url: process.env.LEAVE_SERVICE_URL || 'http://localhost:4003',
      prefix: '/leave',
    });

    this.services.set('attendance', {
      url: process.env.ATTENDANCE_SERVICE_URL || 'http://localhost:4004',
      prefix: '/attendance',
    });

    this.services.set('evaluation', {
      url: process.env.EVALUATION_SERVICE_URL || 'http://localhost:4005',
      prefix: '/evaluation',
    });

    this.services.set('requests', {
      url: process.env.REQUESTS_SERVICE_URL || 'http://localhost:4006',
      prefix: '/requests',
    });

    this.services.set('zkteco', {
      url: process.env.ZKTECO_SERVICE_URL || 'http://localhost:4007',
      prefix: '/zkteco',
      noApiPrefix: true, // ZKTeco service has no global /api/v1 prefix
    });

    this.services.set('jobs', {
      url: process.env.JOBS_SERVICE_URL || 'http://localhost:4008',
      prefix: '/jobs',
    });

    this.services.set('mail', {
      url: process.env.MAIL_SERVICE_URL || 'http://localhost:4009',
      prefix: '/mail',
    });

    this.services.set('patients', {
      url: process.env.PATIENTS_SERVICE_URL || 'http://localhost:4010',
      prefix: '/patients',
    });

    this.services.set('clinical-prosthetics', {
      url: process.env.CLINICAL_PROSTHETICS_SERVICE_URL || 'http://localhost:4011',
      prefix: '/prosthetics',
    });

    this.services.set('clinical-physio', {
      url: process.env.CLINICAL_PHYSIO_SERVICE_URL || 'http://localhost:4012',
      prefix: '/physio',
    });

    this.services.set('appointments', {
      url: process.env.APPOINTMENTS_SERVICE_URL || 'http://localhost:4013',
      prefix: '/appointments',
    });

    this.services.set('clinic-inventory', {
      url: process.env.INVENTORY_SERVICE_URL || 'http://localhost:4014',
      prefix: '/inventory',
    });

    this.services.set('podiatry', {
      url: process.env.PODIATRY_SERVICE_URL || 'http://localhost:4015',
      prefix: '/podiatry',
    });

    this.services.set('referrals', {
      url: process.env.REFERRALS_SERVICE_URL || 'http://localhost:4016',
      prefix: '/referrals',
    });

    this.services.set('patient-app', {
      url: process.env.PATIENT_APP_SERVICE_URL || 'http://localhost:4017',
      prefix: '/patient-app',
    });

    this.services.set('warehouse', {
      url: process.env.WAREHOUSE_SERVICE_URL || 'http://localhost:4018',
      prefix: '/warehouse',
    });

    this.services.set('orthotics', {
      url: process.env.ORTHOTICS_SERVICE_URL || 'http://localhost:4019',
      prefix: '/orthotics',
    });

    this.services.set('cashbox', {
      url: process.env.CASHBOX_SERVICE_URL || 'http://localhost:4020',
      prefix: '/cashbox',
    });

    this.services.set('star-of-month', {
      url: process.env.STAR_OF_MONTH_SERVICE_URL || 'http://localhost:4021',
      prefix: '/star-of-month',
    });

    this.services.set('whatsapp', {
      url: process.env.WHATSAPP_SERVICE_URL || 'http://localhost:4022',
      prefix: '/whatsapp',
    });

    this.services.set('quality', {
      url: process.env.QUALITY_SERVICE_URL || 'http://localhost:4023',
      prefix: '/quality',
    });
  }

  async forward(req: Request, res: Response, serviceName: string) {
    console.log(`[ProxyService] ${req.method} ${req.originalUrl} → ${serviceName}`);

    // B5: حجب المسارات الداخلية من الوصول عبر الـ gateway (خدمة-لخدمة فقط)
    const rawPath = req.originalUrl.split('?')[0];
    if (/\/internal(\/|$|-)/.test(rawPath)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Not found', details: [] },
      });
    }
    // B5: جرّد ترويسة x-internal-token القادمة من العميل قبل أي تمرير
    delete (req.headers as any)['x-internal-token'];

    const service = this.services.get(serviceName);
    console.log(`[ProxyService] service found: ${!!service}`);

    if (!service) {
      return res.status(404).json({
        success: false,
        error: {
          code: 'SERVICE_NOT_FOUND',
          message: `Service ${serviceName} not found`,
          details: [],
        },
      });
    }

    // بناء الـ URL والـ headers خارج try حتى يكونوا متاحين في catch
    let targetPath = req.originalUrl.replace(/^\/api\/v1/, '').split('?')[0];
    const targetUrl = service.noApiPrefix
      ? `${service.url}${targetPath}`
      : `${service.url}/api/v1${targetPath}`;
    console.log('[ProxyService] targetUrl:', targetUrl);

    const headers = { ...req.headers };
    delete headers.host;
    delete headers['content-length'];
    console.log('[ProxyService] entering try block');

    try {

      // multipart/form-data: pipe raw stream directly (axios can't reconstruct it)
      const reqContentType = req.headers['content-type'] || '';
      console.log('[ProxyService] content-type:', reqContentType);
      if (reqContentType.includes('multipart/form-data')) {
        const isExerciseMedia = req.method === 'POST' && EXERCISE_MEDIA_PATH.test(rawPath);
        if (isExerciseMedia) {
          if (Number(req.headers['content-length']) > EXERCISE_MEDIA_MAX_MB * 1024 * 1024 + MULTIPART_OVERHEAD) {
            req.resume(); // نستهلك الباقي حتى تصل الرسالة للمتصفح بدل انقطاع الاتصال
            return res.status(413).json({
              success: false,
              code: 'FILE_TOO_LARGE',
              message: `حجم الملف أكبر من الحد المسموح (${EXERCISE_MEDIA_MAX_MB} ميغابايت)`,
              details: { maxMb: EXERCISE_MEDIA_MAX_MB },
            });
          }
          req.setTimeout(LONG_UPLOAD_TIMEOUT_MS);
        }
        return new Promise<void>((resolve, reject) => {
          const urlObj = new URL(targetUrl);
          const queryString = new URLSearchParams(req.query as any).toString();
          const path = urlObj.pathname + (queryString ? '?' + queryString : '');

          const nodeHttp = require('http');
          const proxyReq = nodeHttp.request(
            {
              hostname: urlObj.hostname,
              port: parseInt(urlObj.port) || 80,
              path,
              method: req.method,
              headers: { ...headers, 'content-type': req.headers['content-type'] },
              timeout: isExerciseMedia ? LONG_UPLOAD_TIMEOUT_MS : parseInt(process.env.UPLOAD_TIMEOUT_MS || '300000', 10),
            },
            (proxyRes: any) => {
              res.status(proxyRes.statusCode);
              Object.keys(proxyRes.headers).forEach((key) => {
                if (key !== 'transfer-encoding') {
                  res.setHeader(key, proxyRes.headers[key]);
                }
              });
              let body = '';
              proxyRes.on('data', (chunk: any) => (body += chunk));
              proxyRes.on('end', () => {
                try {
                  res.json(JSON.parse(body));
                } catch {
                  res.send(body);
                }
                resolve();
              });
            },
          );
          proxyReq.on('timeout', () => {
            proxyReq.destroy(new Error('Upload proxy timeout'));
          });
          proxyReq.on('error', (err: any) => {
            console.error(`Multipart proxy error for ${serviceName}:`, err.message);
            if (!res.headersSent) {
              res.status(503).json({
                success: false,
                error: { code: 'SERVICE_UNAVAILABLE', message: err.message, details: [] },
              });
            }
            resolve();
          });
          req.on('error', (err: any) => {
            console.error(`Client stream error for ${serviceName}:`, err.message);
            proxyReq.destroy(err);
          });
          req.pipe(proxyReq);
        });
      }

      // إرسال الطلب للخدمة — arraybuffer يحافظ على الـ binary files
      console.log('[ProxyService] making HTTP request, method:', req.method, 'body type:', typeof req.body);
      const response = await firstValueFrom(
        this.http.request({
          method: req.method,
          url: targetUrl,
          headers,
          data: req.body,
          params: req.query,
          validateStatus: () => true,
          responseType: 'arraybuffer',
        }),
      );
      console.log('[ProxyService] response received, status:', response.status);

      res.status(response.status);

      Object.keys(response.headers).forEach((key) => {
        if (key !== 'transfer-encoding') {
          res.setHeader(key, response.headers[key]);
        }
      });

      const contentType = response.headers['content-type'] || '';
      const isTextResponse = contentType.includes('application/json') || contentType.includes('text/');
      console.log('[ProxyService] content-type response:', contentType, 'isText:', isTextResponse);

      if (isTextResponse) {
        const text = Buffer.from(response.data).toString('utf8');
        console.log('[ProxyService] sending json response, text length:', text.length);
        try {
          const parsed = JSON.parse(text);
          console.log('[ProxyService] calling res.json');
          return res.json(parsed);
        } catch {
          console.log('[ProxyService] calling res.send (non-json text)');
          return res.send(text);
        }
      }

      // binary response (PDF, image, etc.) — نرجعه كما هو
      console.log('[ProxyService] sending binary response');
      return res.send(Buffer.from(response.data));
    } catch (error) {
      // إذا فشل DNS، flush الـ cache وأعد المحاولة مرة واحدة
      if ((error as any).code === 'ENOTFOUND' || (error as any).code === 'EAI_AGAIN' || !(error as any).message) {
        try {
          const hostname = new URL(service.url).hostname;
          await new Promise<void>((resolve) => dns.resolve4(hostname, () => resolve()));
          // أعد نفس الطلب
          const response = await firstValueFrom(
            this.http.request({
              method: req.method,
              url: targetUrl,
              headers,
              data: req.body,
              params: req.query,
              validateStatus: () => true,
              responseType: 'arraybuffer',
            }),
          );
          res.status(response.status);
          Object.keys(response.headers).forEach((key) => {
            if (key !== 'transfer-encoding') res.setHeader(key, response.headers[key]);
          });
          const ct = response.headers['content-type'] || '';
          if (ct.includes('application/json') || ct.includes('text/')) {
            const text = Buffer.from(response.data).toString('utf8');
            try { return res.json(JSON.parse(text)); } catch { return res.send(text); }
          }
          return res.send(Buffer.from(response.data));
        } catch (retryError) {
          console.error(`Error forwarding to ${serviceName} (retry):`, (retryError as any).message);
        }
      } else {
        console.error(`Error forwarding to ${serviceName}:`, (error as any).message);
      }

      return res.status(503).json({
        success: false,
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: `Service ${serviceName} is unavailable`,
          details: [{ error: (error as any).message }],
        },
      });
    }
  }
}
