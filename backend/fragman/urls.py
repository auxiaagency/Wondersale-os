from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import (
    FragmanStoreConfigView,
    FragmanOverviewView,
    FragmanRawMaterialViewSet,
    FragmanRawMaterialMovementViewSet,
    FragmanPerfumePresetViewSet,
    FragmanProductionBatchViewSet,
    FragmanProductViewSet,
    FragmanCustomerViewSet,
    FragmanSaleOrderViewSet,
    FragmanCounterPayoutViewSet,
    FragmanDailyRegisterShiftViewSet,
    FragmanOperatingExpenseViewSet,
    FragmanOwnerExpenseRecordViewSet,
    FragmanFinancialAnalysisView,
    FragmanProductAnalyticsView,
    FragmanAuditLogViewSet,
)

router = DefaultRouter()
router.register(r'raw-materials', FragmanRawMaterialViewSet, basename='fragman-raw-material')
router.register(r'raw-material-movements', FragmanRawMaterialMovementViewSet, basename='fragman-raw-movement')
router.register(r'presets', FragmanPerfumePresetViewSet, basename='fragman-preset')
router.register(r'batches', FragmanProductionBatchViewSet, basename='fragman-batch')
router.register(r'products', FragmanProductViewSet, basename='fragman-product')
router.register(r'customers', FragmanCustomerViewSet, basename='fragman-customer')
router.register(r'sales', FragmanSaleOrderViewSet, basename='fragman-sale')
router.register(r'counter-payouts', FragmanCounterPayoutViewSet, basename='fragman-counter-payout')
router.register(r'register-shifts', FragmanDailyRegisterShiftViewSet, basename='fragman-register-shift')
router.register(r'operating-expenses', FragmanOperatingExpenseViewSet, basename='fragman-operating-expense')
router.register(r'owner-expenses', FragmanOwnerExpenseRecordViewSet, basename='fragman-owner-expense')
router.register(r'audit-logs', FragmanAuditLogViewSet, basename='fragman-audit-log')

urlpatterns = [
    path('', include(router.urls)),
    path('store-config/', FragmanStoreConfigView.as_view(), name='fragman-store-config'),
    path('overview/', FragmanOverviewView.as_view(), name='fragman-overview'),
    path('financial-analysis/', FragmanFinancialAnalysisView.as_view(), name='fragman-financial-analysis'),
    path('product-analytics/', FragmanProductAnalyticsView.as_view(), name='fragman-product-analytics'),
]
