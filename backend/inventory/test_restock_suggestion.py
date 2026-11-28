from decimal import Decimal
from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from inventory.models import (
    Item,
    ItemVariant,
    StockMovement,
    Store,
    Supplier,
    SupplierOrder,
    SupplierOrderItem,
)
from inventory.services import adjust_stock


User = get_user_model()


class RestockSuggestionTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.store = Store.objects.create(name='Main Store', city='Mumbai')
        self.user = User.objects.create_superuser(
            username='owner_restock_test',
            email='owner_restock@example.com',
            password='password123',
        )
        self.client.force_authenticate(user=self.user)
        self.supplier = Supplier.objects.create(name='Apex Suppliers')
        self.item = Item.objects.create(
            name='Classic Oxford Shirt',
            store=self.store,
            supplier=self.supplier,
            cost_price=Decimal('250.00'),
            selling_price=Decimal('499.00'),
            quantity=0,
        )
        adjust_stock(
            item=self.item,
            change=10,
            reason=StockMovement.REASON_INITIAL_IMPORT,
            note='Initial test stock',
        )
        self.item.refresh_from_db()

    def test_legacy_adjust_stock_still_works_unchanged(self):
        response = self.client.post(
            f'/api/inventory/items/{self.item.id}/adjust-stock/',
            {
                'change': 5,
                'reason': 'restock',
                'note': 'Legacy direct adjust',
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.item.refresh_from_db()
        self.assertEqual(self.item.quantity, 15)
        self.assertEqual(StockMovement.objects.filter(item=self.item, reason='restock').count(), 1)
        self.assertEqual(SupplierOrder.objects.count(), 0)

    def test_restock_suggestion_adds_stock_updates_prices_and_links_supplier_order(self):
        batch_key = 'restock-batch-001'
        response = self.client.post(
            f'/api/inventory/items/{self.item.id}/adjust-stock/',
            {
                'change': 8,
                'reason': 'restock',
                'note': 'Restocked via Add Item lookup',
                'supplier_id': self.supplier.id,
                'batch_key': batch_key,
                'cost_price': '275.00',
                'selling_price': '549.00',
                'mrp': '699.00',
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(Item.objects.filter(store=self.store).count(), 1)

        self.item.refresh_from_db()
        self.assertEqual(self.item.quantity, 18)
        self.assertEqual(self.item.cost_price, Decimal('275.00'))
        self.assertEqual(self.item.selling_price, Decimal('549.00'))
        self.assertEqual(self.item.mrp, Decimal('699.00'))

        movement = StockMovement.objects.get(item=self.item, reason='restock')
        self.assertEqual(movement.change, 8)

        order = SupplierOrder.objects.get(batch_key=batch_key, supplier=self.supplier)
        order_item = SupplierOrderItem.objects.get(order=order, item=self.item)
        self.assertEqual(order_item.quantity, 8)
        self.assertEqual(order_item.cost_price, Decimal('275.00'))
        self.assertEqual(order_item.line_total, Decimal('2200.00'))

    def test_restock_suggestion_with_variant_adjustments(self):
        v1 = ItemVariant.objects.create(item=self.item, name='Blue', quantity=4)
        v2 = ItemVariant.objects.create(item=self.item, name='White', quantity=6)
        self.item.has_variants = True
        self.item.save(update_fields=['has_variants'])

        response = self.client.post(
            f'/api/inventory/items/{self.item.id}/adjust-stock/',
            {
                'change': 5,
                'reason': 'restock',
                'variant_adjustments': [
                    {'id': v1.id, 'change': 2},
                    {'id': v2.id, 'change': 3},
                ],
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.item.refresh_from_db()
        v1.refresh_from_db()
        v2.refresh_from_db()
        self.assertEqual(self.item.quantity, 15)
        self.assertEqual(v1.quantity, 6)
        self.assertEqual(v2.quantity, 9)
