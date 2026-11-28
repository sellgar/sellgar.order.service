export interface OrderItemStateEntity {
  recordUuid: string;
  quantity: number;
  cancelledQuantity: number;
  fulfilledQuantity: number;
  returnedQuantity: number;
  restockedQuantity: number;
}
