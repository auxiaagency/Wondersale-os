from django.urls import path
from . import views

urlpatterns = [
    path('stats/', views.DeliveryStatsView.as_view(), name='delivery-stats'),
    path('warehouses/', views.PickupWarehouseListUpdateView.as_view(), name='delivery-warehouses'),
    path('shipments/', views.DeliveryShipmentListView.as_view(), name='delivery-shipments-list'),
    path('shipments/<int:shipment_id>/', views.DeliveryShipmentDetailView.as_view(), name='delivery-shipment-detail'),
    path('shipments/<int:shipment_id>/check-rates/', views.DeliveryCheckRatesView.as_view(), name='delivery-check-rates'),
    path('shipments/<int:shipment_id>/approve/', views.DeliveryApproveBookView.as_view(), name='delivery-approve-book'),
    path('shipments/<int:shipment_id>/retry-booking/', views.DeliveryRetryBookingView.as_view(), name='delivery-retry-booking'),
    path('shipments/<int:shipment_id>/reject/', views.DeliveryRejectCancelView.as_view(), name='delivery-reject-cancel'),
    path('shipments/<int:shipment_id>/manifest/', views.DeliveryManifestView.as_view(), name='delivery-manifest'),
    path('shipments/<int:shipment_id>/sync-tracking/', views.DeliverySyncTrackingView.as_view(), name='delivery-sync-tracking'),
    path('shipments/<int:shipment_id>/receipt-data/', views.DeliveryReceiptDataView.as_view(), name='delivery-receipt-data'),
    path('shipments/<int:shipment_id>/receipt-pdf/', views.DeliveryReceiptPdfView.as_view(), name='delivery-receipt-pdf'),
    path('shipments/<int:shipment_id>/awb-barcode/', views.DeliveryAwbBarcodeView.as_view(), name='delivery-awb-barcode'),
    path('shipments/<int:shipment_id>/mark-printed/', views.DeliveryMarkPrintedView.as_view(), name='delivery-mark-printed'),
    path('webhooks/nimbuspost/', views.NimbusPostWebhookView.as_view(), name='delivery-nimbuspost-webhook'),
]
