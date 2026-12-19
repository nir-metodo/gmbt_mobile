import axiosInstance from './axiosInstance';
import { ENDPOINTS } from '../../constants/api';
import type { DynamicSection } from '../../components/DynamicFieldsSection';

export type CustomerType = 'company' | 'private';
export type CustomerStatus = 'active' | 'inactive';

export interface CustomerActivity {
  type: string;
  note: string;
  userId?: string;
  userName?: string;
  timestamp: string;
}

export interface Customer {
  id: string;
  name: string;
  type: CustomerType;
  taxId?: string;
  phone?: string;
  email?: string;
  website?: string;
  address?: string;
  city?: string;
  country?: string;
  industry?: string;
  notes?: string;
  ownerId?: string;
  ownerName?: string;
  status: CustomerStatus;
  tags?: string[];
  customFields?: Record<string, any>;
  primaryContactName?: string;
  primaryContactPhone?: string;
  contactsCount?: number;
  customerSince?: string;
  createdVia?: string;
  createdOn?: string;
  modifiedOn?: string;
  activity?: CustomerActivity[];
}

/** Light row returned by SearchCustomers. */
export interface CustomerSearchItem {
  id: string;
  name: string;
  type: CustomerType;
  taxId?: string;
  phone?: string;
  email?: string;
  status: CustomerStatus;
}

export interface CustomerContactRow {
  id: string;
  phoneNumber: string;
  name?: string;
  email?: string;
  ownerName?: string;
}

/** Summary row of a linked record (lead / quote / case / invoice / order / task): `id` + a few fields. */
export type CustomerRecordRow = { id: string } & Record<string, any>;

export interface CustomerKpis {
  contacts: number;
  leads: number;
  quotes: number;
  cases: number;
  invoices: number;
  orders: number;
  tasks: number;
  quotesWonTotal: number;
  invoicesTotal: number;
  invoicesPaidTotal: number;
  ordersTotal: number;
}

/** Digital signature or filled document form (`kind`) tied to the customer's contacts / records. */
export interface LinkedDocument {
  id: string;
  kind: 'signature' | 'form';
  name: string;
  templateId?: string;
  status: string;
  createdAt?: string;
  completedAt?: string;
  relatedName?: string;
  signers?: { name?: string; phone?: string; email?: string; status?: string }[];
}
export interface LinkedGeneratedDoc { id: string; name: string; format?: string; source?: string; createdAt?: string; documentUrl?: string }
export interface LinkedWebForm { id: string; formId: string; formTitle: string; submittedAt?: string }
export interface LinkedFlowRun { id: string; flowName?: string; status?: string; startedAt?: string; completedAt?: string; answers?: Record<string, string> }
export interface LinkedMeeting {
  id: string;
  title: string;
  startDate?: string;
  startTime?: string;
  endTime?: string;
  allDay?: boolean;
  location?: string;
  status?: string;
  linkedType?: string;
  linkedName?: string;
}
export interface LinkedPayment {
  id: string;
  amount?: number | string;
  status?: string;
  description?: string;
  provider?: string;
  entityType?: string;
  linkedRecordType?: string;
  linkedRecordName?: string;
  invoiceNumber?: string;
  createdAt?: unknown;
  paidAt?: unknown;
}
export interface LinkedTableGroup {
  tableId: string;
  tableName?: string;
  tableIcon?: string;
  records: { id: string; name?: string; createdOn?: string }[];
}
/** Everything else tied to a customer (read once, when a "documents / meetings / payments / records" layer opens). */
export interface CustomerLinkedItems {
  documents: LinkedDocument[];
  generated: LinkedGeneratedDoc[];
  webForms: LinkedWebForm[];
  flows: LinkedFlowRun[];
  meetings: LinkedMeeting[];
  payments: LinkedPayment[];
  records: LinkedTableGroup[];
  /** Sections the server could not read (the rest is still returned). */
  errors: string[];
}

export interface CustomerOverview {
  customer: Customer;
  contacts: CustomerContactRow[];
  leads: CustomerRecordRow[];
  quotes: CustomerRecordRow[];
  cases: CustomerRecordRow[];
  invoices: CustomerRecordRow[];
  orders: CustomerRecordRow[];
  tasks: CustomerRecordRow[];
  kpis: CustomerKpis;
}

export interface CustomerActor {
  userId?: string;
  userName?: string;
}

export type CustomerInput = Partial<
  Pick<
    Customer,
    | 'name' | 'type' | 'taxId' | 'phone' | 'email' | 'website' | 'address' | 'city' | 'country'
    | 'industry' | 'notes' | 'ownerId' | 'ownerName' | 'status' | 'tags' | 'customFields'
  >
>;

export interface ConvertResult {
  customerId: string;
  /** false = the contact / lead was linked to a customer that already existed. */
  created: boolean;
  note?: string | null;
  customer: Customer;
}

/** Error thrown by create/update when another customer already has the same tax id / phone / email. */
export interface CustomerDuplicateError extends Error {
  duplicate: true;
  duplicateField: 'taxId' | 'phone' | 'email' | string;
  customerId: string;
  customer?: Customer;
}

export function isCustomerDuplicateError(e: any): e is CustomerDuplicateError {
  return !!e && e.duplicate === true;
}

/** Actor fields the backend writes into the customer activity log. */
export function customerActor(user: { uID?: string | null; userId?: string; fullname?: string; name?: string } | null | undefined): CustomerActor {
  return {
    userId: user?.uID || user?.userId || undefined,
    userName: user?.fullname || user?.name || undefined,
  };
}

// Every Customers endpoint answers HTTP 200 with { success, error?, ... } - turn failures into thrown errors.
function unwrap<T extends Record<string, any>>(data: any): T {
  if (data && data.success === true) return data as T;
  if (data && data.duplicate === true) {
    const err = new Error(data.error || 'duplicate') as CustomerDuplicateError;
    err.duplicate = true;
    err.duplicateField = data.duplicateField;
    err.customerId = data.customerId;
    err.customer = data.customer;
    throw err;
  }
  throw new Error(data?.error || data?.Message || 'Request failed');
}

const arr = <T>(v: any): T[] => (Array.isArray(v) ? v : []);

export const customersApi = {
  async getAll(organization: string): Promise<Customer[]> {
    const res = await axiosInstance.post(ENDPOINTS.GET_CUSTOMERS, { organization });
    return arr<Customer>(unwrap<{ customers: Customer[] }>(res.data).customers);
  },

  async search(organization: string, term: string, limit = 25): Promise<CustomerSearchItem[]> {
    const res = await axiosInstance.post(ENDPOINTS.SEARCH_CUSTOMERS, { organization, term, limit });
    return arr<CustomerSearchItem>(unwrap<{ customers: CustomerSearchItem[] }>(res.data).customers);
  },

  async getById(organization: string, customerId: string): Promise<Customer> {
    const res = await axiosInstance.post(ENDPOINTS.GET_CUSTOMER, { organization, customerId });
    return unwrap<{ customer: Customer }>(res.data).customer;
  },

  async getOverview(organization: string, customerId: string): Promise<CustomerOverview> {
    const res = await axiosInstance.post(ENDPOINTS.GET_CUSTOMER_OVERVIEW, { organization, customerId });
    const o = unwrap<{ overview: CustomerOverview }>(res.data).overview;
    return {
      ...o,
      contacts: arr(o?.contacts),
      leads: arr(o?.leads),
      quotes: arr(o?.quotes),
      cases: arr(o?.cases),
      invoices: arr(o?.invoices),
      orders: arr(o?.orders),
      tasks: arr(o?.tasks),
    };
  },

  /**
   * Documents / signatures / forms / meetings / payments / custom-table records tied to the customer. None of those collections stores a customerId:
   * the server matches them through the customer's contacts and through `recordIds` (ids of its leads, cases, quotes, invoices, orders).
   * It reads several collections, so call it when one of those layers opens - not with the overview.
   */
  async getLinkedItems(organization: string, customerId: string, recordIds: string[]): Promise<CustomerLinkedItems> {
    const res = await axiosInstance.post(ENDPOINTS.GET_CUSTOMER_LINKED_ITEMS, { organization, customerId, recordIds });
    const i = unwrap<{ items?: Partial<CustomerLinkedItems> }>(res.data).items || {};
    return {
      documents: arr(i.documents),
      generated: arr(i.generated),
      webForms: arr(i.webForms),
      flows: arr(i.flows),
      meetings: arr(i.meetings),
      payments: arr(i.payments),
      records: arr<LinkedTableGroup>(i.records).map((g) => ({ ...g, records: arr(g.records) })),
      errors: arr<string>(i.errors),
    };
  },

  /** The org's custom-field sections for customers (built on the web in Customers → Settings; same shape as cases / leads). */
  async getFormSections(organization: string): Promise<DynamicSection[]> {
    const res = await axiosInstance.post(ENDPOINTS.GET_CUSTOMER_SETTINGS, { organization });
    const data = unwrap<{ formSections?: any }>(res.data);
    return Array.isArray(data.formSections) ? data.formSections : Object.values(data.formSections || {});
  },

  async getContacts(organization: string, customerId: string): Promise<CustomerContactRow[]> {
    const res = await axiosInstance.post(ENDPOINTS.GET_CUSTOMER_CONTACTS, { organization, customerId });
    return arr<CustomerContactRow>(unwrap<{ contacts: CustomerContactRow[] }>(res.data).contacts);
  },

  /** Throws a CustomerDuplicateError (see isCustomerDuplicateError) when tax id / phone / email already exist. */
  async create(
    organization: string,
    customer: CustomerInput & { contactPhone?: string },
    actor: CustomerActor,
    allowDuplicate = false,
  ): Promise<{ customerId: string; customer: Customer }> {
    const res = await axiosInstance.post(ENDPOINTS.CREATE_CUSTOMER, {
      organization,
      ...customer,
      ...(allowDuplicate ? { allowDuplicate: true } : {}),
      ...actor,
    });
    return unwrap<{ customerId: string; customer: Customer }>(res.data);
  },

  /** Throws a CustomerDuplicateError when the new tax id / phone / email belongs to another customer. */
  async update(
    organization: string,
    customerId: string,
    fields: CustomerInput,
    actor: CustomerActor,
    allowDuplicate = false,
  ): Promise<Customer> {
    const res = await axiosInstance.post(ENDPOINTS.UPDATE_CUSTOMER, {
      organization,
      customerId,
      ...fields,
      ...(allowDuplicate ? { allowDuplicate: true } : {}),
      ...actor,
    });
    return unwrap<{ customer: Customer }>(res.data).customer;
  },

  async remove(organization: string, customerId: string, actor: CustomerActor): Promise<void> {
    const res = await axiosInstance.post(ENDPOINTS.DELETE_CUSTOMER, { organization, customerId, ...actor });
    unwrap(res.data);
  },

  async addActivity(
    organization: string,
    customerId: string,
    note: string,
    actor: CustomerActor,
    type = 'note',
  ): Promise<CustomerActivity> {
    const res = await axiosInstance.post(ENDPOINTS.ADD_CUSTOMER_ACTIVITY, { organization, customerId, note, type, ...actor });
    return unwrap<{ entry: CustomerActivity }>(res.data).entry;
  },

  async linkContact(organization: string, customerId: string, phone: string, actor: CustomerActor, makePrimary = false): Promise<void> {
    const res = await axiosInstance.post(ENDPOINTS.LINK_CUSTOMER_CONTACT, {
      organization,
      customerId,
      phone,
      ...(makePrimary ? { makePrimary: true } : {}),
      ...actor,
    });
    unwrap(res.data);
  },

  async unlinkContact(organization: string, customerId: string, phone: string, actor: CustomerActor): Promise<void> {
    const res = await axiosInstance.post(ENDPOINTS.UNLINK_CUSTOMER_CONTACT, { organization, customerId, phone, ...actor });
    unwrap(res.data);
  },

  /** "המר ללקוח" from a contact. Idempotent - a contact that already has a customer returns it (created = false). */
  async convertContact(organization: string, phone: string, actor: CustomerActor, overrides: CustomerInput = {}): Promise<ConvertResult> {
    const res = await axiosInstance.post(ENDPOINTS.CONVERT_CONTACT_TO_CUSTOMER, { organization, phone, ...overrides, ...actor });
    return unwrap<ConvertResult & { success: boolean }>(res.data);
  },

  /** "המר ללקוח" from a lead (converts the lead's contact, or builds the customer from the lead itself). */
  async convertLead(organization: string, leadId: string, actor: CustomerActor, overrides: CustomerInput = {}): Promise<ConvertResult> {
    const res = await axiosInstance.post(ENDPOINTS.CONVERT_LEAD_TO_CUSTOMER, { organization, leadId, ...overrides, ...actor });
    return unwrap<ConvertResult & { success: boolean }>(res.data);
  },

  /** Links (or, with an empty customerId, unlinks) one lead / quote / case / invoice / order to a customer. */
  async setRecordCustomer(
    organization: string,
    recordType: 'lead' | 'quote' | 'case' | 'invoice' | 'order',
    recordId: string,
    customerId: string,
  ): Promise<void> {
    const res = await axiosInstance.post(ENDPOINTS.SET_CUSTOMER_RECORD, { organization, recordType, recordId, customerId });
    unwrap(res.data);
  },
};
