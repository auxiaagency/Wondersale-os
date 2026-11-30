from decimal import Decimal
from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from inventory.models import Customer, Item, SaleOrder, StockMovement, Store
from inventory.services import adjust_stock


User = get_user_model()


class AuditLogSearchScopeTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.store = Store.objects.create(name='Bhopal Plaza', city='Bhopal')
        self.user = User.objects.create_superuser(
            username='audit_search_owner',
            email='audit_search@example.com',
            password='password123',
        )
        self.client.force_authenticate(user=self.user)

        # Product whose UID specifically contains 2884
        self.target_item = Item.objects.create(
            uid='SKU2884',
            name='Magic Mug',
            store=self.store,
            cost_price=Decimal('100.00'),
            selling_price=Decimal('199.00'),
            quantity=0,
        )
        # Unrelated product sold to a customer whose phone contains 2884
        self.other_item = Item.objects.create(
            uid='1000272',
            name='Wipes 8*8',
            store=self.store,
            cost_price=Decimal('50.00'),
            selling_price=Decimal('99.00'),
            quantity=0,
        )

        self.customer = Customer.objects.create(
            name='Riya Sharma',
            phone='9328842247',
            store=self.store,
        )
        self.sale_order = SaleOrder.objects.create(
            invoice_number='INV-20261026-0099',
            store=self.store,
            customer=self.customer,
            customer_phone='9328842247',
            subtotal=Decimal('99.00'),
            total_amount=Decimal('99.00'),
            status=SaleOrder.STATUS_COMPLETED,
        )

        self.mv_uid_match = adjust_stock(
            item=self.target_item,
            change=10,
            reason=StockMovement.REASON_RESTOCK,
            note='Manual vendor restock',
            user_display='Raghib',
        )
        adjust_stock(
            item=self.other_item,
            change=10,
            reason=StockMovement.REASON_INITIAL_IMPORT,
            note='Opening stock',
        )
        self.mv_phone_note = adjust_stock(
            item=self.other_item,
            change=-1,
            reason=StockMovement.REASON_SALE,
            note='POS Sale #INV-20261026-0099 (9328842247)',
            user_display='Zanar',
        )
        self.mv_named_sale = adjust_stock(
            item=self.other_item,
            change=-1,
            reason=StockMovement.REASON_SALE,
            note='POS Sale #INV-20261026-0099 (Riya Sharma)',
            user_display='Zanar',
        )

    def _get_ids(self, params):
        resp = self.client.get('/api/inventory/stock-movements/', params)
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        rows = resp.data if isinstance(resp.data, list) else resp.data.get('results', [])
        return [r['id'] for r in rows]

    def test_default_search_only_matches_name_and_uid(self):
        # Omitted search_by defaults to name_uid
        ids_omitted = self._get_ids({'search': '2884'})
        self.assertEqual(ids_omitted, [self.mv_uid_match.id])

        # Explicit name_uid excludes phone note matches
        ids_explicit = self._get_ids({'search': '2884', 'search_by': 'name_uid'})
        self.assertEqual(ids_explicit, [self.mv_uid_match.id])

        # Name lookup still works cleanly
        ids_name = self._get_ids({'search': 'Magic Mug', 'search_by': 'name_uid'})
        self.assertEqual(ids_name, [self.mv_uid_match.id])

    def test_phone_search_matches_phone_notes_and_customer_orders_without_invoice_false_positives(self):
        ids_phone = self._get_ids({'search': '2884', 'search_by': 'phone'})
        self.assertIn(self.mv_phone_note.id, ids_phone)
        self.assertIn(self.mv_named_sale.id, ids_phone)
        self.assertNotIn(self.mv_uid_match.id, ids_phone)

        # Searching invoice year digits ('2026') under phone mode must NOT match #INV-20261026-0099
        ids_year = self._get_ids({'search': '2026', 'search_by': 'phone'})
        self.assertEqual(ids_year, [])

    def test_invoice_search_matches_invoice_without_phone_false_positives(self):
        ids_inv = self._get_ids({'search': '0099', 'search_by': 'invoice'})
        self.assertIn(self.mv_phone_note.id, ids_inv)
        self.assertIn(self.mv_named_sale.id, ids_inv)
        self.assertNotIn(self.mv_uid_match.id, ids_inv)

        # Phone digits must NOT match under invoice mode
        ids_phone_in_inv = self._get_ids({'search': '9328842247', 'search_by': 'invoice'})
        self.assertEqual(ids_phone_in_inv, [])

    def test_staff_note_and_all_modes_plus_summary_consistency(self):
        ids_staff = self._get_ids({'search': 'Zanar', 'search_by': 'staff'})
        self.assertCountEqual(ids_staff, [self.mv_phone_note.id, self.mv_named_sale.id])

        ids_note = self._get_ids({'search': 'vendor restock', 'search_by': 'note'})
        self.assertEqual(ids_note, [self.mv_uid_match.id])

        ids_all = self._get_ids({'search': '2884', 'search_by': 'all'})
        self.assertCountEqual(ids_all, [self.mv_uid_match.id, self.mv_phone_note.id])

        # Verify audit-summary shares identical scoped queryset count
        summary_resp = self.client.get(
            '/api/inventory/stock-movements/audit-summary/',
            {'search': '2884', 'search_by': 'name_uid'},
        )
        self.assertEqual(summary_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(summary_resp.data['total_entries'], 1)

    def test_audit_summary_excludes_returns_from_total_units_added(self):
        item = Item.objects.create(
            uid='RET-TEST-100',
            name='Return Calc Item',
            store=self.store,
            cost_price=Decimal('100.00'),
            selling_price=Decimal('150.00'),
            quantity=0,
        )
        adjust_stock(item=item, change=10, reason=StockMovement.REASON_RESTOCK, note='Purchased 10')
        adjust_stock(item=item, change=-9, reason=StockMovement.REASON_SALE, note='Sold 9')
        adjust_stock(item=item, change=1, reason=StockMovement.REASON_RETURN, note='Returned 1')

        summary_resp = self.client.get(
            '/api/inventory/stock-movements/audit-summary/',
            {'search': 'RET-TEST-100', 'search_by': 'name_uid'},
        )
        self.assertEqual(summary_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(summary_resp.data['total_inward'], 10)
        self.assertEqual(summary_resp.data['total_outward'], 9)
        self.assertEqual(summary_resp.data['total_entries'], 3)
        self.assertEqual(summary_resp.data['current_stock'], 2)

    def test_exact_uid_and_exact_name_take_strict_priority_over_close_matches(self):
        exact_item = Item.objects.create(
            uid='25552',
            name='Solar Light',
            store=self.store,
            cost_price=Decimal('100.00'),
            selling_price=Decimal('199.00'),
            quantity=0,
        )
        prefix_item = Item.objects.create(
            uid='255520',
            name='Solar Light Pro',
            store=self.store,
            cost_price=Decimal('150.00'),
            selling_price=Decimal('299.00'),
            quantity=0,
        )
        close_item = Item.objects.create(
            uid='25557',
            name='Speaker',
            store=self.store,
            cost_price=Decimal('200.00'),
            selling_price=Decimal('399.00'),
            quantity=0,
        )

        mv_exact = adjust_stock(item=exact_item, change=5, reason=StockMovement.REASON_RESTOCK, note='Stock 25552')
        mv_prefix = adjust_stock(item=prefix_item, change=8, reason=StockMovement.REASON_RESTOCK, note='Stock 255520')
        mv_close = adjust_stock(item=close_item, change=4, reason=StockMovement.REASON_RESTOCK, note='Stock 25557')

        # 1. Partial prefix without exact match shows all similar UIDs
        partial_ids = self._get_ids({'search': '2555', 'search_by': 'name_uid'})
        self.assertCountEqual(partial_ids, [mv_exact.id, mv_prefix.id, mv_close.id])

        # 2. Full exact UID ('25552') shows ONLY exact UID item & KPIs (excludes '255520')
        exact_uid_ids = self._get_ids({'search': '25552', 'search_by': 'name_uid'})
        self.assertEqual(exact_uid_ids, [mv_exact.id])

        summary_exact = self.client.get(
            '/api/inventory/stock-movements/audit-summary/',
            {'search': '25552', 'search_by': 'name_uid'},
        )
        self.assertEqual(summary_exact.status_code, status.HTTP_200_OK)
        self.assertEqual(summary_exact.data['total_entries'], 1)
        self.assertEqual(summary_exact.data['total_inward'], 5)
        self.assertEqual(summary_exact.data['current_stock'], 5)

        # 3. Full exact Name ('Solar Light') excludes 'Solar Light Pro'
        exact_name_ids = self._get_ids({'search': 'Solar Light', 'search_by': 'name_uid'})
        self.assertEqual(exact_name_ids, [mv_exact.id])

        # 4. Partial Name ('Solar Lig') shows both similar products
        partial_name_ids = self._get_ids({'search': 'Solar Lig', 'search_by': 'name_uid'})
        self.assertCountEqual(partial_name_ids, [mv_exact.id, mv_prefix.id])
