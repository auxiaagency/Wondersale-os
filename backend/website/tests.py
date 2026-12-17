from decimal import Decimal
import os
from unittest.mock import patch, MagicMock
import requests
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework import status

from inventory.models import Store, Category, SubCategory, Item, ItemImage
from website.models import (
    Customer,
    CustomerOTP,
    CustomerSession,
    OTPRateLimitBucket,
    WebsiteOrder,
    WebsiteOrderItem,
    compute_otp_hmac,
)
from website.views import get_authenticated_customer


class WebsiteAPITests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.store = Store.objects.create(name="Main Store", address="123 Street")
        self.category = Category.objects.create(name="Electronics", description="Gadgets")
        self.subcategory = SubCategory.objects.create(category=self.category, name="Smartphones")

        # Create listed item
        self.listed_item = Item.objects.create(
            store=self.store,
            name="Wonder Phone X",
            uid="WPHONE-X-001",
            cost_price=Decimal("10000.00"),
            selling_price=Decimal("14999.00"),
            mrp=Decimal("16999.00"),
            quantity=15,
            is_listed_on_website=True,
            description="Flagship smartphone",
        )
        self.listed_item.subcategories.add(self.subcategory)

        # Create unlisted item
        self.unlisted_item = Item.objects.create(
            store=self.store,
            name="Secret Internal Stock",
            uid="SECRET-001",
            cost_price=Decimal("50.00"),
            selling_price=Decimal("100.00"),
            mrp=Decimal("120.00"),
            quantity=5,
            is_listed_on_website=False,
        )

    def test_products_list_only_returns_listed_items(self):
        response = self.client.get('/api/website/products/')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        results = response.data.get('results', [])
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]['uid'], "WPHONE-X-001")
        self.assertEqual(results[0]['name'], "Wonder Phone X")

    def test_product_detail_success_for_listed(self):
        response = self.client.get(f'/api/website/products/{self.listed_item.uid}/')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['uid'], "WPHONE-X-001")

    def test_product_detail_404_for_unlisted(self):
        response = self.client.get(f'/api/website/products/{self.unlisted_item.uid}/')
        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)

    def test_categories_list(self):
        response = self.client.get('/api/website/categories/')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data), 1)
        self.assertEqual(response.data[0]['name'], "Electronics")
        self.assertEqual(response.data[0]['items_count'], 1)

    def test_otp_flow_and_customer_auth(self):
        mock_res = MagicMock()
        mock_res.status_code = 200
        mock_res.json.return_value = {'messages': [{'id': 'wamid.test_123'}]}

        with patch.dict(os.environ, {
            'META_WHATSAPP_PHONE_NUMBER_ID': '123456789',
            'META_WHATSAPP_ACCESS_TOKEN': 'test_token',
            'META_GRAPH_API_VERSION': 'v26.0',
            'META_WHATSAPP_OTP_TEMPLATE_NAME': 'wondersale_otp_login',
            'META_WHATSAPP_OTP_TEMPLATE_LANG': 'en_US',
        }):
            with patch('inventory.whatsapp_service.requests.post', return_value=mock_res) as mock_post:
                with patch('website.views.secrets.randbelow', return_value=482910):
                    req_res = self.client.post('/api/website/auth/otp/request/', {'mobile': '9876543210'})

        self.assertEqual(req_res.status_code, status.HTTP_200_OK)
        self.assertEqual(req_res.data['mobile'], '9876543210')
        self.assertEqual(req_res.data['channel'], 'whatsapp')
        self.assertNotIn('dev_otp', req_res.data)

        # Verify Graph API v26.0 payload & HMAC storage
        call_args = mock_post.call_args
        self.assertIn('https://graph.facebook.com/v26.0/123456789/messages', call_args.args[0])
        sent_payload = call_args.kwargs['json']
        self.assertEqual(sent_payload['template']['name'], 'wondersale_otp_login')
        self.assertEqual(sent_payload['message_send_ttl_seconds'], 300)
        self.assertEqual(sent_payload['template']['components'][0]['parameters'][0]['text'], '482910')
        self.assertEqual(sent_payload['template']['components'][1]['parameters'][0]['text'], '482910')

        otp_row = CustomerOTP.objects.get(mobile='9876543210')
        self.assertNotEqual(otp_row.code, '482910')
        self.assertEqual(otp_row.code, compute_otp_hmac('9876543210', '482910'))
        self.assertEqual(otp_row.provider_message_id, 'wamid.test_123')

        # 2. Verify OTP returns single-use action_token (no session issued yet)
        ver_res_a = self.client.post('/api/website/auth/otp/verify/', {
            'mobile': '9876543210',
            'code': '482910',
            'purpose': 'register',
        })
        self.assertEqual(ver_res_a.status_code, status.HTTP_200_OK)
        action_token = ver_res_a.data.get('action_token')
        self.assertTrue(action_token)
        self.assertNotIn('token', ver_res_a.data)

        # 3. Single-use enforcement: replay of same OTP fails
        replay_res = self.client.post('/api/website/auth/otp/verify/', {
            'mobile': '9876543210',
            'code': '482910',
            'purpose': 'register',
        })
        self.assertEqual(replay_res.status_code, status.HTTP_401_UNAUTHORIZED)

        # 4. Weak password is rejected
        weak_res = self.client.post('/api/website/auth/password/set/', {
            'mobile': '9876543210',
            'action_token': action_token,
            'password': 'short',
            'confirm_password': 'short',
        })
        self.assertEqual(weak_res.status_code, status.HTTP_400_BAD_REQUEST)

        # 5. Cross-purpose token rejected on reset endpoint
        cross_res = self.client.post('/api/website/auth/password/reset/', {
            'mobile': '9876543210',
            'action_token': action_token,
            'password': 'WonderUser123',
            'confirm_password': 'WonderUser123',
        })
        self.assertEqual(cross_res.status_code, status.HTTP_401_UNAUTHORIZED)

        # 6. Complete registration by setting password (Argon2id hash)
        set_res = self.client.post('/api/website/auth/password/set/', {
            'mobile': '9876543210',
            'action_token': action_token,
            'name': 'Rahul Sharma',
            'password': 'WonderUser123',
            'confirm_password': 'WonderUser123',
        })
        self.assertEqual(set_res.status_code, status.HTTP_201_CREATED)
        token_a = set_res.data.get('token')
        self.assertTrue(token_a)
        self.assertEqual(set_res.data['customer']['mobile'], '9876543210')
        self.assertEqual(set_res.data['customer']['name'], 'Rahul Sharma')
        self.assertNotIn('password_hash', set_res.data['customer'])

        customer = Customer.objects.get(mobile='9876543210')
        self.assertTrue(customer.password_hash.startswith('argon2'))
        self.assertTrue(customer.check_password('WonderUser123'))

        # 7. Duplicate registration blocked with 409
        dup_res = self.client.post('/api/website/auth/otp/request/', {
            'mobile': '9876543210',
            'purpose': 'register',
        })
        self.assertEqual(dup_res.status_code, status.HTTP_409_CONFLICT)

        # 8. Multi-device password login issues token_b without invalidating token_a
        login_res = self.client.post('/api/website/auth/login/', {
            'mobile': '9876543210',
            'password': 'WonderUser123',
        })
        self.assertEqual(login_res.status_code, status.HTTP_200_OK)
        token_b = login_res.data.get('token')
        self.assertNotEqual(token_a, token_b)

        class DummyReq:
            def __init__(self, tok):
                self.headers = {'Authorization': f'Bearer {tok}'}

        self.assertIsNotNone(get_authenticated_customer(DummyReq(token_a)))
        self.assertIsNotNone(get_authenticated_customer(DummyReq(token_b)))

        # 9. Brute-force password lockout (5 failures -> 429)
        for _ in range(4):
            bad_pw = self.client.post('/api/website/auth/login/', {
                'mobile': '9876543210',
                'password': 'WrongPassword99',
            })
            self.assertEqual(bad_pw.status_code, status.HTTP_401_UNAUTHORIZED)
        lock_pw = self.client.post('/api/website/auth/login/', {
            'mobile': '9876543210',
            'password': 'WrongPassword99',
        })
        self.assertEqual(lock_pw.status_code, status.HTTP_429_TOO_MANY_REQUESTS)

        # 10. Forgot password flow revokes ALL existing device sessions (token_a and token_b)
        OTPRateLimitBucket.objects.filter(key='cooldown:9876543210').delete()
        with patch.dict(os.environ, {
            'META_WHATSAPP_PHONE_NUMBER_ID': '123456789',
            'META_WHATSAPP_ACCESS_TOKEN': 'test_token',
        }):
            with patch('inventory.whatsapp_service.requests.post', return_value=mock_res):
                with patch('website.views.secrets.randbelow', return_value=654321):
                    reset_req = self.client.post('/api/website/auth/otp/request/', {
                        'mobile': '9876543210',
                        'purpose': 'reset',
                    })
        self.assertEqual(reset_req.status_code, status.HTTP_200_OK)

        reset_ver = self.client.post('/api/website/auth/otp/verify/', {
            'mobile': '9876543210',
            'code': '654321',
            'purpose': 'reset',
        })
        self.assertEqual(reset_ver.status_code, status.HTTP_200_OK)
        reset_action_token = reset_ver.data['action_token']

        reset_res = self.client.post('/api/website/auth/password/reset/', {
            'mobile': '9876543210',
            'action_token': reset_action_token,
            'password': 'NewWonderPass99',
            'confirm_password': 'NewWonderPass99',
        })
        self.assertEqual(reset_res.status_code, status.HTTP_200_OK)
        token_c = reset_res.data['token']

        # Prior devices logged out; only token_c is valid
        self.assertIsNone(get_authenticated_customer(DummyReq(token_a)))
        self.assertIsNone(get_authenticated_customer(DummyReq(token_b)))
        self.assertIsNotNone(get_authenticated_customer(DummyReq(token_c)))

        # Lockout cleared and new password works while old password fails
        old_pw_login = self.client.post('/api/website/auth/login/', {
            'mobile': '9876543210',
            'password': 'WonderUser123',
        })
        self.assertEqual(old_pw_login.status_code, status.HTTP_401_UNAUTHORIZED)
        new_pw_login = self.client.post('/api/website/auth/login/', {
            'mobile': '9876543210',
            'password': 'NewWonderPass99',
        })
        self.assertEqual(new_pw_login.status_code, status.HTTP_200_OK)

    def test_otp_rate_limits_failure_preserves_prior_code_and_timeout(self):
        # Seed an existing valid OTP code
        prior_otp = CustomerOTP.objects.create(
            mobile='9876543210',
            code=compute_otp_hmac('9876543210', '111222'),
            expires_at=timezone.now() + timezone.timedelta(minutes=5),
        )

        # 1. Meta API 500 failure marks new OTP used, releases cooldown, and keeps prior_otp valid
        fail_res = MagicMock()
        fail_res.status_code = 500
        fail_res.json.return_value = {'error': {'message': 'Server error'}}

        with patch.dict(os.environ, {
            'META_WHATSAPP_PHONE_NUMBER_ID': '123456789',
            'META_WHATSAPP_ACCESS_TOKEN': 'test_token',
        }):
            with patch('inventory.whatsapp_service.requests.post', return_value=fail_res):
                res = self.client.post('/api/website/auth/otp/request/', {'mobile': '9876543210'})

        self.assertEqual(res.status_code, status.HTTP_502_BAD_GATEWAY)
        prior_otp.refresh_from_db()
        self.assertFalse(prior_otp.is_used)
        self.assertEqual(CustomerOTP.objects.filter(mobile='9876543210', is_used=False).count(), 1)

        # 2. Timeout keeps new OTP valid and enforces cooldown on immediate retry
        with patch.dict(os.environ, {
            'META_WHATSAPP_PHONE_NUMBER_ID': '123456789',
            'META_WHATSAPP_ACCESS_TOKEN': 'test_token',
            'OTP_RESEND_COOLDOWN_SECONDS': '30',
        }):
            with patch('inventory.whatsapp_service.requests.post', side_effect=requests.Timeout()):
                with patch('website.views.secrets.randbelow', return_value=777888):
                    timeout_res = self.client.post('/api/website/auth/otp/request/', {'mobile': '9876543210'})
                cooldown_res = self.client.post('/api/website/auth/otp/request/', {'mobile': '9876543210'})

        self.assertEqual(timeout_res.status_code, status.HTTP_200_OK)
        self.assertTrue(timeout_res.data['delivery_uncertain'])
        self.assertEqual(cooldown_res.status_code, status.HTTP_429_TOO_MANY_REQUESTS)
        self.assertIn('retry_after', cooldown_res.data)

        # Timeout-issued code still verifies
        ver_timeout = self.client.post('/api/website/auth/otp/verify/', {
            'mobile': '9876543210',
            'code': '777888',
        })
        self.assertEqual(ver_timeout.status_code, status.HTTP_200_OK)

    def test_otp_five_attempt_lockout_and_ip_throttle(self):
        CustomerOTP.objects.create(
            mobile='9876543211',
            code=compute_otp_hmac('9876543211', '999000'),
            expires_at=timezone.now() + timezone.timedelta(minutes=5),
        )
        for i in range(4):
            res = self.client.post('/api/website/auth/otp/verify/', {'mobile': '9876543211', 'code': '000000'})
            self.assertEqual(res.status_code, status.HTTP_401_UNAUTHORIZED)
        # 5th failed attempt locks out the OTP row
        lock_res = self.client.post('/api/website/auth/otp/verify/', {'mobile': '9876543211', 'code': '000000'})
        self.assertEqual(lock_res.status_code, status.HTTP_429_TOO_MANY_REQUESTS)

        # Even the right code fails once locked
        after_lock = self.client.post('/api/website/auth/otp/verify/', {'mobile': '9876543211', 'code': '999000'})
        self.assertEqual(after_lock.status_code, status.HTTP_401_UNAUTHORIZED)

        # Per-IP throttling blocks cycling through different phone numbers
        mock_res = MagicMock()
        mock_res.status_code = 200
        mock_res.json.return_value = {'messages': [{'id': 'wamid.ip_test'}]}
        with patch.dict(os.environ, {
            'META_WHATSAPP_PHONE_NUMBER_ID': '123456789',
            'META_WHATSAPP_ACCESS_TOKEN': 'test_token',
            'OTP_MAX_PER_IP_10MIN': '2',
            'INTERNAL_PROXY_SECRET': 'proxy-secret-xyz',
        }):
            with patch('inventory.whatsapp_service.requests.post', return_value=mock_res):
                r1 = self.client.post(
                    '/api/website/auth/otp/request/',
                    {'mobile': '9876543212'},
                    HTTP_X_CLIENT_IP='203.0.113.10',
                    HTTP_X_INTERNAL_SECRET='proxy-secret-xyz',
                )
                r2 = self.client.post(
                    '/api/website/auth/otp/request/',
                    {'mobile': '9876543213'},
                    HTTP_X_CLIENT_IP='203.0.113.10',
                    HTTP_X_INTERNAL_SECRET='proxy-secret-xyz',
                )
                r3 = self.client.post(
                    '/api/website/auth/otp/request/',
                    {'mobile': '9876543214'},
                    HTTP_X_CLIENT_IP='203.0.113.10',
                    HTTP_X_INTERNAL_SECRET='proxy-secret-xyz',
                )
        self.assertEqual(r1.status_code, status.HTTP_200_OK)
        self.assertEqual(r2.status_code, status.HTTP_200_OK)
        self.assertEqual(r3.status_code, status.HTTP_429_TOO_MANY_REQUESTS)

    def test_order_creation_and_tracking(self):
        # Place order
        order_payload = {
            'mobile': '9876543210',
            'customer_name': 'Rahul Sharma',
            'delivery_address': {
                'address_line': 'Flat 101, Galaxy Apts',
                'city': 'Mumbai',
                'pincode': '400001'
            },
            'items': [
                {'item_id': self.listed_item.id, 'quantity': 2}
            ],
            'payment_method': 'COD'
        }
        res = self.client.post('/api/website/orders/', order_payload, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        tracking_id = res.data['tracking_id']
        self.assertTrue(tracking_id)
        self.assertEqual(Decimal(str(res.data['order']['total_amount'])), Decimal("29998.00"))

        # Track order (must mask PENDING as PROCESSING until employee approves)
        track_res = self.client.get(f'/api/website/orders/track/{tracking_id}/')
        self.assertEqual(track_res.status_code, status.HTTP_200_OK)
        self.assertEqual(track_res.data['status'], 'PROCESSING')
        self.assertEqual(track_res.data['customer_status'], 'PROCESSING')
        self.assertIsNone(track_res.data['awb_number'])
        self.assertEqual(len(track_res.data['items']), 1)

    def test_admin_orders_and_stats(self):
        from staff.models import StaffRole, StaffMember
        role = StaffRole.objects.create(name="Website Manager", allowed_modules=["website"])
        staff = StaffMember(staff_id="WEB01", name="Web Staff", role=role, store=self.store)
        staff.set_password("StrongStaffPass123!")
        staff.save()
        auth_headers = {
            'HTTP_X_STAFF_ID': staff.staff_id,
            'HTTP_X_SESSION_TOKEN': staff.session_token,
        }

        # Create an order first
        customer = Customer.objects.create(mobile="9999999999", name="Test Admin Cust")
        order = WebsiteOrder.objects.create(
            order_number="WS-TEST-1",
            tracking_id="TRK-TEST-1",
            customer=customer,
            total_amount=Decimal("500.00"),
            status="PENDING"
        )

        # Unauthenticated admin request is rejected
        unauth_res = self.client.get('/api/website/admin/stats/')
        self.assertEqual(unauth_res.status_code, status.HTTP_403_FORBIDDEN)

        # Authenticated admin stats
        stats_res = self.client.get('/api/website/admin/stats/', **auth_headers)
        self.assertEqual(stats_res.status_code, status.HTTP_200_OK)
        self.assertEqual(stats_res.data['total_listed_items'], 1)
        self.assertEqual(stats_res.data['total_orders'], 1)
        self.assertEqual(stats_res.data['pending_orders'], 1)

        # Direct status bypass to CONFIRMED without delivery approval is blocked
        bypass_res = self.client.patch(
            f'/api/website/admin/orders/{order.id}/',
            {'status': 'CONFIRMED'},
            format='json',
            **auth_headers,
        )
        self.assertEqual(bypass_res.status_code, status.HTTP_409_CONFLICT)

    def test_weight_bracket_shipping_quote_and_suggestions(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        from website.shipping_service import calculate_weight_bracket, resolve_shipping_zone

        # 1. Verify zone mapping and bracket rates from NimbusPost chart
        self.assertEqual(resolve_shipping_zone('462001'), 'A')
        self.assertEqual(resolve_shipping_zone('452001'), 'B')
        self.assertEqual(resolve_shipping_zone('400001'), 'C')
        self.assertEqual(resolve_shipping_zone('302001'), 'D')
        self.assertEqual(resolve_shipping_zone('781001'), 'E')

        q250 = calculate_weight_bracket(250, '462001')
        self.assertEqual(q250['bracket_key'], '250g')
        self.assertEqual(q250['shipping_fee'], 28.35)

        q350 = calculate_weight_bracket(350, '462001')
        self.assertEqual(q350['bracket_key'], '500g')
        self.assertEqual(q350['remaining_headroom_grams'], 150.0)
        self.assertEqual(q350['shipping_fee'], 29.4)

        q501 = calculate_weight_bracket(501, '462001')
        self.assertEqual(q501['bracket_key'], '1kg')
        self.assertEqual(q501['shipping_fee'], 61.95)

        # 2. Seed weighted items with images (350g main item + 120g best seller + 200g too heavy + 100g out of stock)
        img_bytes = b'GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;'
        def make_img(name):
            return SimpleUploadedFile(name, img_bytes, content_type='image/gif')

        main_350g = Item.objects.create(
            store=self.store,
            name="Coffee Maker 350g",
            uid="WT-350",
            cost_price=Decimal("200.00"),
            selling_price=Decimal("499.00"),
            mrp=Decimal("599.00"),
            quantity=10,
            weight=Decimal("350.00"),
            is_listed_on_website=True,
        )
        ItemImage.objects.create(item=main_350g, image=make_img("w350.gif"), is_primary=True)

        fit_120g = Item.objects.create(
            store=self.store,
            name="Spice Jar 120g",
            uid="WT-120",
            cost_price=Decimal("50.00"),
            selling_price=Decimal("120.00"),
            mrp=Decimal("150.00"),
            quantity=25,
            weight=Decimal("120.00"),
            is_listed_on_website=True,
        )
        ItemImage.objects.create(item=fit_120g, image=make_img("w120.gif"), is_primary=True)

        heavy_200g = Item.objects.create(
            store=self.store,
            name="Heavy Bowl 200g",
            uid="WT-200",
            cost_price=Decimal("80.00"),
            selling_price=Decimal("199.00"),
            mrp=Decimal("249.00"),
            quantity=20,
            weight=Decimal("200.00"),
            is_listed_on_website=True,
        )
        ItemImage.objects.create(item=heavy_200g, image=make_img("w200.gif"), is_primary=True)

        oos_100g = Item.objects.create(
            store=self.store,
            name="Out of Stock Spoon 100g",
            uid="WT-OOS",
            cost_price=Decimal("30.00"),
            selling_price=Decimal("80.00"),
            mrp=Decimal("99.00"),
            quantity=0,
            weight=Decimal("100.00"),
            is_listed_on_website=True,
        )
        ItemImage.objects.create(item=oos_100g, image=make_img("woos.gif"), is_primary=True)

        with patch('inventory.dashboard_services.get_dashboard_analytics', return_value={
            'best_selling_products': [
                {'item_id': heavy_200g.id},
                {'item_id': oos_100g.id},
                {'item_id': fit_120g.id},
            ]
        }):
            quote_res = self.client.post('/api/website/shipping/quote/', {
                'pincode': '462001',
                'items': [{'item_id': main_350g.id, 'quantity': 1}],
                'limit': 6,
            }, format='json')

        self.assertEqual(quote_res.status_code, status.HTTP_200_OK)
        self.assertEqual(quote_res.data['bracket_key'], '500g')
        self.assertEqual(quote_res.data['remaining_headroom_grams'], 150.0)
        self.assertEqual(quote_res.data['shipping_fee'], 29.4)
        suggestion_uids = [s['uid'] for s in quote_res.data['suggestions']]
        self.assertEqual(suggestion_uids, ['WT-120'])
        self.assertEqual(Decimal(str(quote_res.data['suggestions'][0]['weight'])), Decimal('120.00'))

        # 3. Adding 120g suggestion keeps exact same delivery charge (₹29.40) and drops headroom to 30g
        quote_after = self.client.post('/api/website/shipping/quote/', {
            'pincode': '462001',
            'items': [
                {'item_id': main_350g.id, 'quantity': 1},
                {'item_id': fit_120g.id, 'quantity': 1},
            ],
            'limit': 6,
        }, format='json')
        self.assertEqual(quote_after.status_code, status.HTTP_200_OK)
        self.assertEqual(quote_after.data['current_weight_grams'], 470.0)
        self.assertEqual(quote_after.data['remaining_headroom_grams'], 30.0)
        self.assertEqual(quote_after.data['shipping_fee'], 29.4)

        # 4. OrderCreateView persists shipping_fee, weight, zone, and adds shipping to total_amount
        order_res = self.client.post('/api/website/orders/', {
            'mobile': '9876543210',
            'customer_name': 'Rahul Sharma',
            'delivery_address': {
                'address_line': 'MP Nagar',
                'city': 'Bhopal',
                'pincode': '462001',
            },
            'items': [
                {'item_id': main_350g.id, 'quantity': 1},
                {'item_id': fit_120g.id, 'quantity': 1},
            ],
            'payment_method': 'COD',
        }, format='json')
        self.assertEqual(order_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Decimal(str(order_res.data['order']['shipping_fee'])), Decimal('29.40'))
        self.assertEqual(Decimal(str(order_res.data['order']['total_weight_grams'])), Decimal('470.00'))
        self.assertEqual(order_res.data['order']['shipping_zone'], 'A')
        self.assertEqual(Decimal(str(order_res.data['order']['total_amount'])), Decimal('648.40'))
