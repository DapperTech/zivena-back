import type { AuthUser } from "../../shared/auth/types";
import { QuotationModel } from "../quotations/quotation.model";
import { orders, orderScope, suppliers } from "./operations.store";
import { withId } from "./operations.service";
import { cancunDay } from "./operations.rules";
import type { Stage } from "./operations.types";

interface PageQuery {
  page: number;
  limit: number;
  search: string;
  status?: Stage;
  openIncidents?: "true" | "false";
}
function searchFields(search: string, fields: string[]) {
  if (!search) return {};
  const escaped = search.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
  return { $or: fields.map((field) => ({ [field]: { $regex: escaped, $options: "i" } })) };
}

export async function orderList(query: PageQuery, user: AuthUser) {
  const { page, limit, status, search } = query;
  const selector = {
    ...orderScope(user),
    ...(status && { status }),
    ...(query.openIncidents === "true" && { "incidents.status": "open" }),
    ...searchFields(search, ["folio", "contact.name", "contact.company", "products.sku"])
  };
  const [items, total] = await Promise.all([
    orders()
      .find(selector, {
        projection: {
          folio: 1,
          quotationFolio: 1,
          status: 1,
          total: 1,
          currency: 1,
          contact: 1,
          clientId: 1,
          ownerName: 1,
          updatedAt: 1,
          dueOn: 1,
          followUpOn: 1
        }
      })
      .sort({ updatedAt: -1, _id: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray(),
    orders().countDocuments(selector)
  ]);
  return { items: items.map(withId), page, limit, total };
}

export async function approvedList(query: PageQuery, user: AuthUser) {
  const { page, limit, search } = query;
  const [result] = await QuotationModel.aggregate([
    {
      $match: {
        $and: [
          user.roles?.includes("admin") ? {} : { "assignedTo.uid": user.uid },
          { $or: [{ status: "approved" }, { "events.status": "approved" }] },
          searchFields(search, ["folio", "contact.name", "contact.company"])
        ]
      }
    },
    { $project: { folio: 1, updatedAt: 1, company: "$contact.company", name: "$contact.name" } },
    {
      $lookup: {
        from: "erp_orders",
        localField: "_id",
        foreignField: "_id",
        pipeline: [{ $project: { _id: 1 } }],
        as: "order"
      }
    },
    { $match: { "order.0": { $exists: false } } },
    {
      $lookup: {
        from: "orders",
        localField: "_id",
        foreignField: "quotationId",
        pipeline: [{ $match: { status: { $ne: "cancelled" } } }, { $limit: 1 }, { $project: { _id: 1 } }],
        as: "historical"
      }
    },
    { $match: { "historical.0": { $exists: false } } },
    {
      $facet: {
        items: [
          { $sort: { updatedAt: -1, _id: 1 } },
          { $skip: (page - 1) * limit },
          { $limit: limit },
          { $project: { _id: 0, id: { $toString: "$_id" }, folio: 1, company: 1, name: 1 } }
        ],
        count: [{ $count: "value" }]
      }
    }
  ]);
  return { items: result.items, page, limit, total: result.count[0]?.value ?? 0 };
}

export async function supplierList(query: PageQuery) {
  const { page, limit, search } = query;
  const selector = searchFields(search, ["name", "specialty", "contact"]);
  const [items, total] = await Promise.all([
    suppliers()
      .find(selector)
      .sort({ name: 1, _id: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray(),
    suppliers().countDocuments(selector)
  ]);
  return { items: items.map(withId), page, limit, total };
}

export async function operationsSummary(user: AuthUser) {
  const today = cancunDay();
  const count = (condition: unknown) => ({ $sum: { $cond: [condition, 1, 0] } });
  const [summary] = await orders()
    .aggregate([
      { $match: { ...orderScope(user), status: { $ne: "delivered" } } },
      {
        $group: {
          _id: null,
          open: { $sum: 1 },
          production: count({ $eq: ["$status", "production"] }),
          ready: count({ $eq: ["$status", "ready"] }),
          shipped: count({ $eq: ["$status", "shipped"] }),
          overdue: count({ $and: [{ $ne: ["$dueOn", null] }, { $lt: ["$dueOn", today] }] }),
          followups: count({ $and: [{ $ne: ["$followUpOn", null] }, { $lte: ["$followUpOn", today] }] })
        }
      },
      { $project: { _id: 0 } }
    ])
    .toArray();
  return summary ?? { open: 0, production: 0, ready: 0, shipped: 0, overdue: 0, followups: 0 };
}

// Stock is reserved to an order and a specific decorated variant, including lines sharing the same SKU.
export async function inventoryList(query: PageQuery) {
  const { page, limit, search } = query;
  const [result] = await orders()
    .aggregate([
      { $match: { status: { $nin: ["shipped", "delivered"] } } },
      { $unwind: { path: "$products", includeArrayIndex: "lineIndex" } },
      { $match: searchFields(search, ["folio", "products.sku", "products.name"]) },
      {
        $set: {
          linePurchases: {
            $filter: { input: "$purchases", as: "po", cond: { $eq: ["$$po.lineIndex", "$lineIndex"] } }
          },
          reserved: {
            $filter: {
              input: { $ifNull: ["$allocations", []] },
              as: "alloc",
              cond: { $eq: ["$$alloc.lineIndex", "$lineIndex"] }
            }
          }
        }
      },
      {
        $project: {
          _id: 0,
          orderId: { $toString: "$_id" },
          folio: 1,
          lineIndex: 1,
          sku: "$products.sku",
          name: "$products.name",
          variant: "$products.metadata.variant",
          quantity: "$products.quantity",
          purchased: { $sum: "$linePurchases.quantity" },
          allocated: { $sum: "$reserved.quantity" },
          received: { $sum: "$linePurchases.received" },
          stock: { $add: [{ $sum: "$linePurchases.received" }, { $sum: "$reserved.quantity" }] }
        }
      },
      {
        $facet: {
          items: [{ $sort: { folio: 1, lineIndex: 1 } }, { $skip: (page - 1) * limit }, { $limit: limit }],
          count: [{ $count: "value" }]
        }
      }
    ])
    .toArray();
  return { items: result.items, page, limit, total: result.count[0]?.value ?? 0 };
}
