export interface WabaNumberInfo {
  PhoneNumberId?: string;
  phoneNumberId?: string;
  DisplayNumber?: string;
  displayNumber?: string;
  Label?: string;
  label?: string;
  Color?: string;
  color?: string;
  DefaultTemplateId?: string;
  defaultTemplateId?: string;
  IsPrimary?: boolean;
  isPrimary?: boolean;
}

export interface User {
  fullname: string;
  name?: string;
  email: string;
  photoURL: string | null;
  userId: string;
  organization: string;
  wabaNumber: string | null;
  wabaNumbers?: WabaNumberInfo[];
  assignedWhatsAppNumbers?: string[];
  /** Chat channels the user may use (whatsapp | messenger | instagram | website). Empty/absent = all. */
  allowedChannels?: string[];
  timeZone: string | null;
  phoneNumber: string | null;
  uID: string | null;
  Email: string;
  PhoneNumber: string | null;
  authToken: string;
  refreshToken: string | null;
  SecurityRole: 'Admin' | 'Chat' | 'Basic' | 'Custom';
  Permissions: Record<string, boolean> | null;
  hasItsOwnSim: boolean;
  planName: string | null;
  language: 'en' | 'he';
  Language: 'en' | 'he';
  DataVisibility?: Record<string, 'all' | 'own' | 'byPhone'>;
}

export interface Contact {
  id: string;
  name: string;
  phoneNumber: string;
  email?: string;
  keys?: string[] | string;
  ownerId?: string;
  ownerName?: string;
  // Shared contact ownership: more people who own the contact. An array from GetContactById; the list API sends "a,b".
  coOwnerIds?: string[] | string;
  coOwnerNames?: string[] | string;
  organization?: string;
  createdOn?: string;
  modifiedOn?: string;
  isRead?: boolean;
  isSpam?: boolean;
  photoURL?: string;
  lastMessage?: string;
  lastMessageTime?: string;
  time?: string;
  from?: string;
  to?: string;
  lastMessageDirection?: string;
  lastConversationStatus?: string;
  lastConversationCategory?: string;
  [key: string]: any;
}

export interface Message {
  id: string;
  messageId: string;
  from: string;
  to: string;
  text?: string;
  body?: string;
  timestamp: string;
  createdOn?: string;
  type: 'text' | 'image' | 'video' | 'audio' | 'document' | 'sticker' | 'location' | 'template' | 'internal' | 'media' | string;
  messageType?: string;
  status: 'sent' | 'delivered' | 'read' | 'failed' | 'pending';
  direction: 'Inbound' | 'Outbound' | 'inbound' | 'outbound';
  mediaUrl?: string;
  MediaUrl?: string;
  media_url?: string;
  mediaType?: string;
  fileName?: string;
  /** User-given name for a media message (searchable) and the media-library folder it is filed under. */
  mediaTitle?: string;
  mediaFolderId?: string;
  /** Saved text of a voice message (set by the server on the first "Transcribe"). */
  mediaTranscription?: string;
  isStarred?: boolean;
  quotedMessage?: Message;
  ContextMessageId?: string;
  senderName?: string;
  sentByName?: string;
  createdByName?: string;
  sentFromApp?: boolean;
  templateId?: string;
  templateName?: string;
  templateConfig?: any;
  reactions?: Record<string, string> | MessageReaction[];
  errorMessage?: string;
  isHistoryMediaSuccess?: boolean;
  isInternal?: boolean;
  contextMessageId?: string;
  fromNumberId?: string;
  // Id of the optimistic bubble the app sent this message under (saved by the server; lets the app match it exactly).
  clientMessageId?: string;
  isHistory?: boolean;
  isForwarded?: boolean;
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  contacts?: Array<{ name?: { formatted_name?: string; first_name?: string; last_name?: string }; phones?: Array<{ phone?: string; type?: string }> }>;
  caption?: string;
  /** Reply buttons / list this message carried (sent by a bot, the AI agent or the public API). The message's own `text` is the body. */
  interactive?: InteractiveContent | null;
}

/** One option of an interactive message: a reply button or a list row. `id` is the one the customer's tap comes back with (not shown in the chat). */
export interface InteractiveOption {
  id?: string;
  title?: string;
  /** List rows only. */
  description?: string;
}

/** The header above the body: a text, or (reply buttons only) an image / video / document. */
export interface InteractiveHeaderContent {
  type?: 'text' | 'image' | 'video' | 'document' | string;
  text?: string;
  url?: string;
  fileName?: string;
}

/** What the server saves on a message sent with buttons / a list / a link button (the same shape the web chat draws). */
export interface InteractiveContent {
  kind?: 'buttons' | 'list' | 'cta_url' | string;
  header?: InteractiveHeaderContent | null;
  footer?: string;
  /** kind = buttons */
  buttons?: InteractiveOption[];
  /** kind = list: the label of the button that opens the list, and its rows grouped in sections. */
  listButton?: string;
  sections?: Array<{ title?: string; rows?: InteractiveOption[] }>;
  /** kind = cta_url: ONE button that opens a web page (WhatsApp reports no tap back). */
  link?: { text?: string; url?: string } | null;
}

export interface MessageReaction {
  emoji: string;
  userId: string;
}

export interface Chat {
  id: string;
  phoneNumber: string;
  contactName: string;
  lastMessage: string;
  lastMessageTime: string;
  unreadCount: number;
  isRead?: boolean;
  profilePicture?: string;
  isOnline?: boolean;
  category?: string;
  status?: string;
  lastConversationStatus?: string;
  lastConversationCategory?: string;
  lastMessageDirection?: string;
  assignedTo?: string;
  ownerId?: string;
  ownerName?: string;
  tags?: string[];
  keys?: string[] | string;
  // The customer (company) the contact belongs to - shown on the row when the Customers module is on.
  customerId?: string;
  customerEntityName?: string;
  leadStageName?: string;
  leadStageColor?: string;
  caseStageName?: string;
  caseStageColor?: string;
  isCTWA?: boolean;
  lastFromNumberId?: string;
  wabaPhoneNumberId?: string;
  wabaPhoneNumberIds?: string[];
  // false = a human agent has NOT reviewed the conversation yet (undefined/true = reviewed).
  humanReviewed?: boolean;
  // User IDs who have an UNREAD internal message (@-mention) on this contact. Used to show a
  // distinct "internal mention" indicator on the chat row + drive the "internal" list filter.
  usersWithUnreadInternalMessages?: string[];
}

export interface Lead {
  id: string;
  title: string;
  contactPhone?: string;
  contactName?: string;
  contactId?: string;
  phoneNumber?: string;
  companyName?: string;
  jobTitle?: string;
  pipelineId?: string;
  stageId?: string;
  stageName?: string;
  stage?: string;
  value?: number;
  currency?: string;
  priority?: 'low' | 'medium' | 'high';
  status?: string;
  source?: string;
  medium?: string;
  notes?: string;
  owner?: string;
  ownerId?: string;
  ownerName?: string;
  /** Additional owners of the lead (they see it even with "own" data visibility). Same fields as the web lead form. */
  coOwnerIds?: string[];
  coOwnerNames?: string[];
  description?: string;
  expectedCloseDate?: string;
  nextFollowUp?: string;
  followUpEnabled?: boolean;
  followUpInterval?: number;
  followUpUnit?: 'hours' | 'days' | 'weeks';
  followUpTemplateId?: string;
  followUpTemplateName?: string;
  followUpRepeat?: number;
  followUpMaxRepeats?: number;
  followUpSentCount?: number;
  followUpMappingMode?: 'auto' | 'manual';
  score?: number;
  lostReason?: string;
  tags?: string[];
  relatedContacts?: any[];
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  gclid?: string;
  fbclid?: string;
  referrerUrl?: string;
  organization?: string;
  createdOn?: string;
  modifiedOn?: string;
  createdAt?: string;
  updatedAt?: string;
  interestedProducts?: Array<{ productId: string; name: string; unitPrice?: number; sku?: string; category?: string; quantity?: number }>;
}

export interface LeadStage {
  id: string;
  name: string;
  color: string;
  order: number;
  isWon?: boolean;
  isLost?: boolean;
  autoQuote?: {
    enabled?: boolean;
    quoteTitle?: string;
    validDays?: number;
    tax?: number;
    discount?: number;
    defaultNotes?: string;
  };
}

export interface Task {
  id: string;
  taskId?: string;
  title: string;
  description?: string;
  status: 'open' | 'pending' | 'in_progress' | 'completed' | 'cancelled';
  priority: 'low' | 'medium' | 'high' | 'urgent';
  taskType?: 'phone_call' | 'follow_up' | 'meeting' | 'general' | 'other';
  taskTypeCustom?: string;
  dueDate?: string;
  completedDate?: string;
  createdOn?: string;
  modifiedOn?: string;
  createdById?: string;
  createdByName?: string;
  assignedToId?: string;
  assignedToName?: string;
  modifiedById?: string;
  modifiedByName?: string;
  relatedTo?: {
    type: string;
    entityId: string;
    entityName: string;
    tableName?: string;
  };
  source?: string;
  sourceDetails?: string;
  tags?: string[];
  category?: string;
  reminderEnabled?: boolean;
  reminderDate?: string;
  reminderSent?: boolean;
  reminderTimezone?: string;
  reminderRecipientType?: string;
  reminderRecipientValue?: string;
  createdAt?: string;
  updatedAt?: string;
  completedAt?: string;
  assignedTo?: string;
  relatedContactId?: string;
  relatedContactName?: string;
  relatedLeadId?: string;
  relatedLeadName?: string;
  relatedCaseId?: string;
  relatedCaseName?: string;
}

export interface Case {
  id: string;
  subject?: string;
  title?: string;
  description?: string;
  contactPhone?: string;
  contactName?: string;
  contactId?: string;
  assignedTo?: string;
  assignedToName?: string;
  pipelineId?: string;
  stageId?: string;
  stageName?: string;
  status: string;
  category?: string;
  categoryName?: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  source?: string;
  ownerId?: string;
  ownerName?: string;
  dueDate?: string;
  notes?: string;
  tags?: string[];
  relatedContacts?: any[];
  nextFollowUp?: string;
  followUpEnabled?: boolean;
  followUpInterval?: number;
  followUpUnit?: 'hours' | 'days' | 'weeks';
  followUpTemplateId?: string;
  followUpTemplateName?: string;
  followUpRepeat?: number;
  followUpMaxRepeats?: number;
  followUpSentCount?: number;
  followUpMappingMode?: 'auto' | 'manual';
  organization?: string;
  createdBy?: string;
  createdOn?: string;
  modifiedOn?: string;
  createdAt?: string;
  updatedAt?: string;
  resolvedAt?: string;
}

export interface Quote {
  id: string;
  title: string;
  quoteNumber?: string;
  date?: string;
  validUntil?: string;
  contactId?: string;
  contactName?: string;
  contactPhone?: string;
  contactEmail?: string;
  contactCompany?: string;
  phoneNumber?: string;
  leadId?: string;
  leadTitle?: string;
  currency: string;
  items: QuoteItem[];
  discount?: number;
  discountType?: 'percent' | 'fixed';
  tax?: number;
  /** true = the line prices already include VAT (VAT is backed out of `total`); missing/false = prices are ex-VAT. */
  pricesIncludeVat?: boolean;
  subtotal?: number;
  discountAmount?: number;
  afterDiscount?: number;
  taxAmount?: number;
  total?: number;
  notes?: string;
  terms?: string;
  status: 'draft' | 'sent' | 'accepted' | 'awaiting_payment' | 'paid' | 'rejected' | 'expired';
  salespersonId?: string;
  salespersonName?: string;
  showSalesperson?: boolean;
  showSignatureLine?: boolean;
  signers?: Array<{ name: string; role: string }>;
  additionalContacts?: Array<{ name: string; phone: string; email: string }>;
  showShipping?: boolean;
  shipping?: { address?: string; city?: string; floor?: string; elevator?: boolean; notes?: string };
  showBankDetails?: boolean;
  bankDetails?: { bankName?: string; branchNumber?: string; accountNumber?: string; accountName?: string };
  branding?: any;
  createdOn?: string;
  modifiedOn?: string;
  createdAt?: string;
  updatedAt?: string;
  sentAt?: string;
  viewCount?: number;
  lastViewedAt?: string;
  /** Set by the backend when an invoice was issued from this quote. */
  invoiceGeneratedId?: string;
  invoiceDocumentNumber?: string;
}

export interface QuoteItem {
  id?: string;
  /** Legacy app lines only — the web (and now the app) keep the whole line text in `description`. */
  name?: string;
  description?: string;
  quantity: number;
  unitPrice: number;
  discount?: number;
  total: number;
  image?: string;
  images?: string[];
  /** 'item' (default) | 'discount' (promotion line, subtracted before tax) */
  type?: string;
  /** 'delivery' | 'linked' | 'extra' — lines that come with a catalog product */
  lineKind?: string;
  link?: string;
  promoId?: string;
  /** Add-ons the product offers (shown to the customer under the product) */
  availableExtras?: { name: string; price: number; image?: string; link?: string }[];
  selectedByCustomer?: boolean;
  selectedAt?: string;
}

export interface ESignatureSigner {
  signerRole: string;
  signerName: string;
  signerEmail?: string;
  signerPhone?: string;
  status: 'pending' | 'signed';
  signingToken?: string;
  signedAt?: string;
  signatureUrl?: string;
}

export interface ESignatureDocument {
  id: string;
  documentId?: string;
  title: string;
  documentName?: string;
  status: 'pending' | 'partiallySigned' | 'signed' | 'expired' | 'cancelled';
  contactId?: string;
  contactName?: string;
  phoneNumber?: string;
  documentUrl?: string;
  originalFileUrl?: string;
  signedFileUrl?: string;
  signedAt?: string;
  signatureUrl?: string;
  createdAt: string;
  expiresAt?: string;
  token?: string;
  signers?: ESignatureSigner[];
  requiresSequentialSigning?: boolean;
  language?: 'en' | 'he';
  uploadedBy?: string;
  uploadedByName?: string;
}

export interface PhoneCall {
  id: string;
  contactId?: string;
  contactName?: string;
  phoneNumber: string;
  direction: 'inbound' | 'outbound';
  status: 'answered' | 'missed' | 'busy' | 'no_answer' | 'voicemail';
  duration: number;
  startTime: string;
  endTime?: string;
  recordingUrl?: string;
  transcription?: string;
  aiSummary?: string;
  aiActionItems?: string[];
  leadId?: string;
  createdAt: string;
  /** 'pbx' = office-number call log (web "Phone Calls" source); 'app' = call logged from the phone's own dialer. */
  source?: 'pbx' | 'app';
  callId?: string;
  agentName?: string;
  relatedTo?: { type: string; entityId?: string; entityName?: string };
}

export interface CallRule {
  id: string;
  name: string;
  enabled: boolean;
  condition: CallRuleCondition;
  action: CallRuleAction;
}

export interface CallRuleCondition {
  type: 'lead_stage' | 'call_duration' | 'call_status' | 'contact_tag';
  operator: 'equals' | 'greater_than' | 'less_than' | 'contains';
  value: string;
}

export interface CallRuleAction {
  type: 'move_stage' | 'create_task' | 'send_message' | 'update_lead' | 'add_tag';
  params: Record<string, any>;
}

export interface TimelineEvent {
  id: string;
  type: 'message' | 'call' | 'lead_update' | 'task' | 'note' | 'email' | 'stage_change';
  title: string;
  description?: string;
  timestamp: string;
  metadata?: Record<string, any>;
}

export interface AppSettings {
  callRecordingEnabled: boolean;
  callRules: CallRule[];
  pushNotificationsEnabled: boolean;
  language: 'en' | 'he';
  theme: 'light' | 'dark' | 'system';
}

export interface OrgUser {
  id: string;
  uID?: string;
  userId?: string;
  userName: string;
  fullname?: string;
  name?: string;
  email: string;
  phoneNumber?: string;
  securityRole: 'Admin' | 'Chat' | 'Basic' | 'Custom';
  SecurityRole?: 'Admin' | 'Chat' | 'Basic' | 'Custom';
  permissions?: Record<string, boolean>;
  dataVisibility?: Record<string, 'all' | 'own' | 'byPhone'>;
  isActive: boolean;
  createdAt?: string;
  profilePicture?: string;
  language?: 'en' | 'he';
  timeZone?: string;
}

export interface MediaFolder {
  id: string;
  name: string;
  color: string;
  scope: 'organization' | 'personal';
  createdBy?: string;
  createdByName?: string;
  createdAt?: string;
  fileCount?: number;
}

export interface MediaFile {
  id: string;
  name: string;
  url: string;
  type: 'image' | 'video' | 'audio' | 'document';
  mimeType?: string;
  size?: number;
  folderId?: string;
  folderName?: string;
  uploadedBy?: string;
  uploadedByName?: string;
  createdAt?: string;
  thumbnailUrl?: string;
}

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

export interface Template {
  id: string;
  templateId?: string;
  name: string;
  category: string;
  language: string;
  status: string;
  components: any[];
  modifiedOn?: string;
  // Gambot metadata
  friendlyName?: string;
  usageType?: string;
  variableMappingJson?: string;
  showInQuickSend?: boolean;
}

export interface QuickMessage {
  id: string;
  title: string;
  message: string;
  shortcut?: string;
  // Optional attached media (library file or device upload) - sent together with the text as its caption.
  messageId?: string;
  mediaUrl?: string;
  mediaName?: string;
  mediaMimeType?: string;
  mediaFileType?: string;
  mediaSize?: number;
  // Who may use it: 'all' (default / legacy) | 'me' (creator only) | 'users' (creator + sharedWithUserIds).
  visibility?: 'all' | 'me' | 'users';
  sharedWithUserIds?: string[];
  createdById?: string;
  canEdit?: boolean;
}

export interface QuickMessageVisibility {
  visibility: 'all' | 'me' | 'users';
  sharedWithUserIds: string[];
}

/** Media fields persisted on a quick message (empty mediaUrl = no media). */
export interface QuickMessageMedia {
  mediaUrl: string;
  mediaName: string;
  mediaMimeType: string;
  mediaFileType: string;
  mediaSize: number;
}

export interface PipelineSettings {
  id: string;
  name: string;
  stages: LeadStage[];
}

export interface CaseSettings {
  pipelines: Array<{ stages: LeadStage[] }>;
  caseStatuses: Array<{ id: string; name: string; color: string; isDefault?: boolean; order: number }>;
  categories: Array<{ id: string; name: string; color: string; order: number }>;
  sla?: { enabled: boolean; responseTime: number; resolutionTime: number };
}
