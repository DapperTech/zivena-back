import { Address, Metadata } from "../../shared/types/common";

export type ClientFiscalData = {
  businessName?: string;
  taxId?: string;
  taxRegime?: string;
};

export type ClientEntity = {
  id: string;
  name: string;
  company?: string;
  email?: string;
  addresses: Address[];
  phone?: string;
  fiscalData: ClientFiscalData;
  metadata: Metadata;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type ClientSummary = Pick<ClientEntity, "id" | "name" | "company" | "phone" | "email" | "isActive" | "createdAt" | "updatedAt">;

export const commercialClient = ({ id, name, company, email, phone, isActive, createdAt, updatedAt }: ClientSummary): ClientSummary =>
  ({ id, name, company, email, phone, isActive, createdAt, updatedAt });
