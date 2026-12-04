import { IRepository } from "../../shared/repositories/IRepository";
import { CreateClientDto, UpdateClientDto } from "./client.dto";
import { ClientModel } from "./client.model";
import { ClientEntity, ClientSummary, commercialClient } from "./client.types";

const mapToEntity = (doc: {
  _id: { toString(): string };
  name: string;
  company?: string | null;
  email?: string | null;
  addresses: ClientEntity["addresses"];
  phone?: string | null;
  fiscalData: ClientEntity["fiscalData"];
  metadata: Record<string, unknown>;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}): ClientEntity => ({
  id: doc._id.toString(),
  name: doc.name,
  company: doc.company ?? undefined,
  email: doc.email ?? undefined,
  addresses: doc.addresses,
  phone: doc.phone ?? undefined,
  fiscalData: doc.fiscalData,
  metadata: doc.metadata,
  isActive: doc.isActive,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt
});

export class ClientRepository implements IRepository<ClientEntity, CreateClientDto, UpdateClientDto> {
  async findAll(): Promise<ClientEntity[]> {
    const docs = await ClientModel.find().sort({ createdAt: -1 });
    return docs.map((doc) => mapToEntity(doc));
  }

  async findSummaries(): Promise<ClientSummary[]> {
    const docs = await ClientModel.find().select("name company email phone isActive createdAt updatedAt")
      .sort({ createdAt: -1 }).lean();
    return docs.map(({ _id, ...doc }) => commercialClient({
      ...doc, id: String(_id), company: doc.company ?? undefined, email: doc.email ?? undefined, phone: doc.phone ?? undefined
    }));
  }

  async findById(id: string): Promise<ClientEntity | null> {
    const doc = await ClientModel.findById(id);
    return doc ? mapToEntity(doc) : null;
  }

  async create(payload: CreateClientDto): Promise<ClientEntity> {
    const doc = await ClientModel.create(payload);
    return mapToEntity(doc);
  }

  async updateById(id: string, payload: UpdateClientDto): Promise<ClientEntity | null> {
    const { expectedUpdatedAt, ...changes } = payload;
    const filter = { _id: id, ...(expectedUpdatedAt && { updatedAt: expectedUpdatedAt }) };
    const doc = await ClientModel.findOneAndUpdate(filter, { $set: changes }, {
      returnDocument: "after",
      runValidators: true
    });

    return doc ? mapToEntity(doc) : null;
  }
}
