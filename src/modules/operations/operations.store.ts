import mongoose, { Types } from "mongoose";
import type { AuthUser } from "../../shared/auth/types";
import { ValidationAppError } from "../../shared/errors/AppError";
import type { Order, Supplier } from "./operations.types";

export const orders = () => mongoose.connection.db!.collection<Order>("erp_orders");
export const suppliers = () => mongoose.connection.db!.collection<Supplier>("erp_suppliers");
export const orderScope = (user: AuthUser) => (user.roles?.includes("admin") ? {} : { ownerUid: user.uid });

export function orderObjectId(id: string) {
  if (!/^[a-f\d]{24}$/i.test(id)) throw new ValidationAppError("Identificador inválido.");
  return new Types.ObjectId(id);
}
