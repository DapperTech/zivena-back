import { ConflictAppError, NotFoundAppError } from "../../shared/errors/AppError";
import { CreateClientDto, UpdateClientDto } from "./client.dto";
import { ClientRepository } from "./client.repository";
import { ClientEntity, ClientSummary } from "./client.types";

export class ClientService {
  constructor(private readonly clientRepository: ClientRepository) {}

  async listClients(): Promise<ClientSummary[]> {
    return this.clientRepository.findSummaries();
  }

  async getClientById(id: string): Promise<ClientEntity> {
    const client = await this.clientRepository.findById(id);
    if (!client) {
      throw new NotFoundAppError("Client not found");
    }

    return client;
  }

  async createClient(payload: CreateClientDto): Promise<ClientEntity> {
    return this.clientRepository.create(payload);
  }

  async updateClient(id: string, payload: UpdateClientDto): Promise<ClientEntity> {
    const client = await this.clientRepository.updateById(id, payload);
    if (client) return client;
    if (payload.expectedUpdatedAt && await this.clientRepository.findById(id)) {
      throw new ConflictAppError("Client was updated by someone else");
    }
    throw new NotFoundAppError("Client not found");
  }

  archiveClient(id: string): Promise<ClientEntity> {
    return this.updateClient(id, { isActive: false });
  }
}
