import { chatsApi } from './api/chats';
import { quotesApi } from './api/quotes';
import { invoicesApi } from './api/invoices';
import { buildQuoteHtml, getQuotePdfBranding, renderPdfUrl } from '../utils/documentPdf';
import { resolveFromNumberId } from './whatsappDocSender';
import { formatCurrency } from '../utils/formatters';
import { currencySymbol } from '../utils/currency';
import type { Quote } from '../types';

/**
 * Closed window: sends the default "sendQuote" template WITH the quote PDF as its document header (the template is created with a DOCUMENT
 * header, so Meta rejects a send without one - "#132012 header: Format mismatch, expected DOCUMENT"). The PDF is rendered on the server from the
 * same HTML as the quote preview; its public URL goes to the backend as the `header_document` variable (same variable the web uses with base64).
 */
export async function sendQuoteTemplateWithPdf(user: any, quote: Quote, templateId: string, fromNumberId?: string): Promise<void> {
  const org = user?.organization;
  const branding = await getQuotePdfBranding(org);
  const fileName = `quote_${quote.quoteNumber || quote.id || 'doc'}.pdf`;
  const pdfUrl = await renderPdfUrl(org, buildQuoteHtml(quote, branding), fileName.replace(/\.pdf$/i, ''));
  const entry = (idx: number, val: string, label: string, variable?: string) => ({
    index: idx, bodyVarIndex: idx, Variable: variable || `dynamic_var${idx}`,
    variableLabel: label, dataSource1: 'data_source1_HardCoded', dataSource2: '',
    conditionOperator: '', parameters_hardCoded_Text: val,
    field1: [], field2: [], table1: '', table2: '', retrieveFields: [],
  });
  await chatsApi.sendTemplateMessage(
    org, quote.phoneNumber || quote.contactPhone || '', templateId, user.uID || user.userId,
    [
      entry(1, quote.contactName || '', 'שם לקוח'),
      entry(2, quote.quoteNumber || quote.title || '', 'מספר הצעת מחיר'),
      { ...entry(0, pdfUrl, 'מסמך', 'header_document'), parameters_webhook_value: fileName },
    ],
    fromNumberId || undefined,
  );
}

/**
 * Sends one quote to its customer through Gambot WhatsApp — the same flow as the quote screen's "send on WhatsApp":
 * window open → regular message with the link; closed → the org's default "sendQuote" WABA template.
 * A draft is marked "sent". Throws an Error with a readable (Hebrew) message when it cannot be sent.
 */
export async function sendQuoteViaGambot(user: any, quote: Quote): Promise<'regular' | 'template'> {
  const org = user?.organization;
  const phone = quote.phoneNumber || quote.contactPhone;
  if (!org) throw new Error('חסר ארגון');
  if (!phone) throw new Error('אין מספר טלפון ללקוח');

  const publicUrl = `https://www.gambot.co.il/quote?org=${encodeURIComponent(org)}&id=${encodeURIComponent(quote.id || '')}`;
  const fromNumberId = await resolveFromNumberId(user, org, phone);

  let isLive = false;
  try {
    const expStr = await chatsApi.getConversationExpiration(org, phone, fromNumberId || undefined);
    if (expStr) {
      const exp = new Date(expStr);
      isLive = !isNaN(exp.getTime()) && exp > new Date();
    }
  } catch { /* treat as closed */ }

  let mode: 'regular' | 'template';
  if (isLive) {
    const text = `שלום ${quote.contactName || ''},\nהצעת המחיר "${quote.title}" מוכנה עבורך 📄\nמספר הצעה: ${quote.quoteNumber || ''}\nסה"כ: ${formatCurrency(quote.total || 0, currencySymbol(quote.currency))}\n\n${publicUrl}`;
    await chatsApi.sendMessage(
      org, phone, text, user.fullname, user.uID || user.userId,
      undefined, user.wabaNumber || undefined, user.email || undefined, fromNumberId || undefined,
    );
    mode = 'regular';
  } else {
    const defRes = await chatsApi.getDefaultMessageTemplates(org);
    const assignment = defRes?.Data?.templates?.sendQuote;
    const templateId = Array.isArray(assignment?.templateId) ? (assignment.templateId[0] || '') : (assignment?.templateId || '');
    if (!templateId) throw new Error('השיחה סגורה ואין תבנית ברירת מחדל לשליחת הצעת מחיר');
    await sendQuoteTemplateWithPdf(user, quote, templateId, fromNumberId);
    mode = 'template';
  }

  // Sent → a draft becomes "sent". The server decides on the stored quote (the row here may be stale), so an approved quote is never pushed back.
  if (quote.id) await quotesApi.markSent(org, quote.id, user.fullname).catch(() => {});
  return mode;
}
