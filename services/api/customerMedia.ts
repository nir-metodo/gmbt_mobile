import axiosInstance from './axiosInstance';
import { ENDPOINTS } from '../../constants/api';

// Media of a customer: its own files + folders, the files of its contacts and the media of its contacts' WhatsApp chats.
// Separate from the Media Manager; the server checks the "customers" permission on every call. Every endpoint answers HTTP 200 { success, error?, ... }.

export type MediaSource = 'customer' | 'contact' | 'chat';
export type MediaFileType = 'image' | 'video' | 'audio' | 'document';

export interface CustomerMediaItem {
  /** Unique across sources (customer / contact files: the record id; chat media: "chat:{contact}:{message}"). */
  id: string;
  source: MediaSource;
  name: string;
  url: string;
  fileType: MediaFileType;
  mimeType?: string;
  size?: number;
  /** The customer folder it was put in ('' = none). Set for media of every source. */
  folderId: string;
  createdOn: string;
  uploadedByName?: string;
  /** WhatsApp media only. */
  direction?: 'inbound' | 'outbound' | '';
  sentByName?: string;
  contactId: string;
  contactName: string;
}

export interface CustomerMediaFolder {
  id: string;
  name: string;
  color: string;
  createdOn?: string;
  createdByName?: string;
}

export interface CustomerMediaData {
  customerFiles: CustomerMediaItem[];
  contactFiles: CustomerMediaItem[];
  chat: CustomerMediaItem[];
  folders: CustomerMediaFolder[];
  contacts: { id: string; name: string }[];
}

export interface PickedFile {
  uri: string;
  name: string;
  type: string;
  size?: number;
}

export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
export const UPLOAD_BATCH = 10; // files per call
export const MOVE_CHUNK = 200; // what the server takes in one move / delete call

/** Failures arrive as { success: false, error }; the error text is kept (callers look for FOLDER_EXISTS / forbidden). */
function unwrap<T extends Record<string, any>>(data: any): T {
  if (data && data.success === true) return data as T;
  throw new Error(data?.error || data?.Message || 'Request failed');
}

const list = <T>(v: any): T[] => (Array.isArray(v) ? v : []);

export const customerMediaApi = {
  async get(organization: string, customerId: string): Promise<CustomerMediaData> {
    const res = await axiosInstance.post(ENDPOINTS.GET_CUSTOMER_MEDIA, { organization, customerId });
    const d = unwrap<Record<string, any>>(res.data);
    return {
      customerFiles: list<CustomerMediaItem>(d.customerFiles),
      contactFiles: list<CustomerMediaItem>(d.contactFiles),
      chat: list<CustomerMediaItem>(d.chat),
      folders: list<CustomerMediaFolder>(d.folders),
      contacts: list<{ id: string; name: string }>(d.contacts),
    };
  },

  async createFolder(organization: string, customerId: string, name: string, color?: string): Promise<CustomerMediaFolder> {
    const res = await axiosInstance.post(ENDPOINTS.CREATE_CUSTOMER_MEDIA_FOLDER, { organization, customerId, name, color });
    return unwrap<{ folder: CustomerMediaFolder }>(res.data).folder;
  },

  async updateFolder(
    organization: string,
    customerId: string,
    folderId: string,
    fields: { name?: string; color?: string },
  ): Promise<CustomerMediaFolder> {
    const res = await axiosInstance.post(ENDPOINTS.UPDATE_CUSTOMER_MEDIA_FOLDER, { organization, customerId, folderId, ...fields });
    return unwrap<{ folder: CustomerMediaFolder }>(res.data).folder;
  },

  /** keepFiles: the media in the folder stays with the customer (without a folder); otherwise a folder that holds media is refused (FOLDER_NOT_EMPTY). */
  async deleteFolder(organization: string, customerId: string, folderId: string, keepFiles = true): Promise<void> {
    const res = await axiosInstance.post(ENDPOINTS.DELETE_CUSTOMER_MEDIA_FOLDER, { organization, customerId, folderId, keepFiles });
    unwrap(res.data);
  },

  /** Puts media of any source in a folder ('' = out of its folder). Up to MOVE_CHUNK items per call. */
  async move(
    organization: string,
    customerId: string,
    items: { id: string; source: MediaSource }[],
    folderId: string,
  ): Promise<number> {
    const refs = items.map((i) => ({ id: i.id, source: i.source }));
    const res = await axiosInstance.post(ENDPOINTS.MOVE_CUSTOMER_MEDIA, {
      organization,
      customerId,
      items: refs,
      // a server that predates `items` still moves the customer files among them
      fileIds: refs.filter((i) => i.source === 'customer').map((i) => i.id),
      folderId: folderId || '',
    });
    return Number(unwrap<{ moved?: number }>(res.data).moved ?? 0);
  },

  /** Only files uploaded to the customer can be deleted. */
  async remove(organization: string, customerId: string, fileIds: string[]): Promise<number> {
    const res = await axiosInstance.post(ENDPOINTS.DELETE_CUSTOMER_MEDIA, { organization, customerId, fileIds });
    return Number(unwrap<{ deleted?: number }>(res.data).deleted ?? 0);
  },

  /** Up to UPLOAD_BATCH files, 100MB each. Organization / customer / folder travel in the query string (the tenant guard does not read multipart bodies). */
  async upload(organization: string, customerId: string, folderId: string, files: PickedFile[]): Promise<{ saved: number; rejected: string[] }> {
    const form = new FormData();
    files.forEach((f) => form.append('files', { uri: f.uri, name: f.name, type: f.type || 'application/octet-stream' } as any));
    const qs = `organization=${encodeURIComponent(organization)}&customerId=${encodeURIComponent(customerId)}&folderId=${encodeURIComponent(folderId || '')}`;
    const res = await axiosInstance.post(`${ENDPOINTS.UPLOAD_CUSTOMER_MEDIA}?${qs}`, form);
    const d = unwrap<{ files?: any[]; rejected?: { name: string; error: string }[] }>(res.data);
    return { saved: list(d.files).length, rejected: list<{ name: string; error: string }>(d.rejected).map((r) => `${r.name}: ${r.error}`) };
  },
};
