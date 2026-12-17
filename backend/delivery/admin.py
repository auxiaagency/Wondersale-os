from django.contrib import admin
from .models import (
    PickupWarehouse,
    NimbusAuthToken,
    DeliveryShipment,
    DeliveryTrackingEvent,
    DeliveryAuditLog,
)


class DeliveryTrackingEventInline(admin.TabularInline):
    model = DeliveryTrackingEvent
    extra = 0
    readonly_fields = ['source', 'status_code', 'status_label', 'location', 'remarks', 'event_time']


@admin.register(PickupWarehouse)
class PickupWarehouseAdmin(admin.ModelAdmin):
    list_display = ['nimbus_warehouse_name', 'store', 'pickup_city', 'pickup_pincode', 'is_default_online_hub', 'is_active']
    search_fields = ['nimbus_warehouse_name', 'store__name', 'pickup_pincode']


@admin.register(DeliveryShipment)
class DeliveryShipmentAdmin(admin.ModelAdmin):
    list_display = [
        'website_order',
        'receipt_number',
        'approval_status',
        'delivery_status',
        'awb_number',
        'courier_name',
        'approved_by_name',
        'receipt_printed_count',
        'created_at',
    ]
    list_filter = ['approval_status', 'delivery_status', 'payment_type', 'provider_mode']
    search_fields = ['website_order__order_number', 'awb_number', 'receipt_number', 'nimbus_shipment_id']
    inlines = [DeliveryTrackingEventInline]


@admin.register(DeliveryAuditLog)
class DeliveryAuditLogAdmin(admin.ModelAdmin):
    list_display = ['created_at', 'shipment', 'action', 'actor_name', 'actor_staff_id', 'notes']
    list_filter = ['action', 'created_at']
    search_fields = ['shipment__website_order__order_number', 'shipment__awb_number', 'actor_name', 'notes']

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(NimbusAuthToken)
class NimbusAuthTokenAdmin(admin.ModelAdmin):
    list_display = ['provider_email', 'expires_at', 'updated_at']
