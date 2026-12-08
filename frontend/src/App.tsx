import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";

import { AuthProvider } from "./utils/AuthContext";
import ProtectedRoute from "./components/ProtectedRoutes";

import Home from "./pages/Home";
import NotFound from "./pages/NotFound";
import ProductList from "./pages/ProductList";
import ProductDetails from "./pages/ProductDetails";
import CreateProduct from "./pages/CreateProduct";
import AdjustStock from "./pages/AdjustStock";
import TransferStock from "./pages/TransferStock";
import InventoryOverview from "./pages/InventoryOverview";
import InventoryCount from "./pages/InventoryCount";
import InventoryCountDetail from "./pages/InventoryCountDetail";
import InventoryCountReview from "./pages/InventoryCountReview";
import StockMovementHistory from "./pages/StockMovementHistory";
import Dashboard from "./pages/Dashboard";
import AcceptInvitationPage from "./pages/AcceptInvitationPage";
import CustomLoginPage from "./pages/CustomLoginPage";
import VerifyEmailPage from "./pages/VerifyEmailPage";
import ResendVerificationPage from "./pages/ResendVerificationPage";
import ForgotPasswordPage from "./pages/ForgotPasswordPage";
import ResetPasswordPage from "./pages/ResetPasswordPage";
import Locations from "./pages/Locations";
import CategoriesAdmin from "./pages/CategoriesAdmin";
import Settings from "./pages/Settings";
import Suppliers from "./pages/Suppliers";
import Receiving from "./pages/Receiving";
import ReceivingDetail from "./pages/ReceivingDetail";
import Reorder from "./pages/Reorder";
import IncomingTransfers from "./pages/IncomingTransfers";
import ShelfLabels from "./pages/ShelfLabels";
import PurchaseOrders from "./pages/PurchaseOrders";
import PurchaseOrderDetail from "./pages/PurchaseOrderDetail";
import Approvals from "./pages/Approvals";
import ImportData from "./pages/ImportData";

function LegacyInventoryRedirect() {
  const location = useLocation();

  return <Navigate to={`/inventory${location.search}`} replace />;
}

function LegacyMovementRedirect() {
  const location = useLocation();

  return (
    <Navigate
      to={`/movements${location.search}`}
      replace
    />
  );
}

function LegacyProductRedirect() {
  return <Navigate to="/product_list" replace />;
}

function LegacyCountRedirect() {
  const location = useLocation();

  return <Navigate to={`/counts${location.search}`} replace />;
}

function LegacyCountDetailRedirect() {
  const location = useLocation();
  const countId = location.pathname.split("/").pop() ?? "";

  return (
    <Navigate
      to={`/counts/${encodeURIComponent(countId)}${location.search}`}
      replace
    />
  );
}

function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={<CustomLoginPage />} />
          <Route path="/register" element={<Navigate to="/login" replace />} />
          <Route path="/accept-invitation" element={<AcceptInvitationPage />} />

          <Route
            path="/dashboard"
            element={
              <ProtectedRoute>
                <Dashboard />
              </ProtectedRoute>
            }
          />

          <Route
            path="/product_list"
            element={
              <ProtectedRoute>
                <ProductList />
              </ProtectedRoute>
            }
          />

          <Route
            path="/products/:id"
            element={
              <ProtectedRoute>
                <ProductDetails />
              </ProtectedRoute>
            }
          />

          <Route
            path="/product_list/:sku"
            element={
              <ProtectedRoute>
                <LegacyProductRedirect />
              </ProtectedRoute>
            }
          />

          {/* Only Managers and Inventory Staff can create products. */}
          <Route
            path="/create_product"
            element={
              <ProtectedRoute allowedRoles={["Manager", "Inventory Staff"]}>
                <CreateProduct />
              </ProtectedRoute>
            }
          />

          <Route
            path="/products/new"
            element={
              <ProtectedRoute allowedRoles={["Manager", "Inventory Staff"]}>
                <CreateProduct />
              </ProtectedRoute>
            }
          />

          <Route
            path="/adjust_stock"
            element={
              <ProtectedRoute allowedRoles={["Manager", "Inventory Staff"]}>
                <AdjustStock />
              </ProtectedRoute>
            }
          />

          <Route
            path="/transfer_stock"
            element={
              <ProtectedRoute allowedRoles={["Manager", "Inventory Staff"]}>
                <TransferStock />
              </ProtectedRoute>
            }
          />

          {/* Shelf Labels: Managers and Inventory Staff only. */}
          <Route
            path="/shelf-labels"
            element={
              <ProtectedRoute allowedRoles={["Manager", "Inventory Staff"]}>
                <ShelfLabels />
              </ProtectedRoute>
            }
          />

          <Route
            path="/inventory_overview"
            element={<LegacyInventoryRedirect />}
          />

          <Route
            path="/inventory"
            element={
              <ProtectedRoute>
                <InventoryOverview />
              </ProtectedRoute>
            }
          />

          {/* Counts: Managers and Inventory Staff only. */}
          <Route
            path="/counts"
            element={
              <ProtectedRoute allowedRoles={["Manager", "Inventory Staff"]}>
                <InventoryCount />
              </ProtectedRoute>
            }
          />

          <Route
            path="/counts/:countId/review"
            element={
              <ProtectedRoute allowedRoles={["Manager"]}>
                <InventoryCountReview />
              </ProtectedRoute>
            }
          />

          <Route
            path="/counts/:countId"
            element={
              <ProtectedRoute allowedRoles={["Manager", "Inventory Staff"]}>
                <InventoryCountDetail />
              </ProtectedRoute>
            }
          />

          <Route
            path="/inventory_count"
            element={
              <ProtectedRoute>
                <LegacyCountRedirect />
              </ProtectedRoute>
            }
          />

          <Route
            path="/inventory_count/:countId"
            element={
              <ProtectedRoute>
                <LegacyCountDetailRedirect />
              </ProtectedRoute>
            }
          />

          {/* Movement History: Managers and Inventory Staff only. */}
          <Route
            path="/movements"
            element={
              <ProtectedRoute allowedRoles={["Manager", "Inventory Staff"]}>
                <StockMovementHistory />
              </ProtectedRoute>
            }
          />

          <Route
            path="/stock_movement_history"
            element={
              <ProtectedRoute>
                <LegacyMovementRedirect />
              </ProtectedRoute>
            }
          />

          {/* F14: Manager-only movement approvals. */}
          <Route
            path="/approvals"
            element={
              <ProtectedRoute allowedRoles={["Manager"]}>
                <Approvals />
              </ProtectedRoute>
            }
          />

          {/* Suppliers: Managers and Inventory Staff only. */}
          <Route
            path="/suppliers"
            element={
              <ProtectedRoute allowedRoles={["Manager", "Inventory Staff"]}>
                <Suppliers />
              </ProtectedRoute>
            }
          />

          <Route
            path="/receiving"
            element={
              <ProtectedRoute>
                <Receiving />
              </ProtectedRoute>
            }
          />

          <Route
            path="/receiving/:id"
            element={
              <ProtectedRoute>
                <ReceivingDetail />
              </ProtectedRoute>
            }
          />

          {/* Locations: all roles can view; only Managers mutate. */}
          <Route
            path="/locations"
            element={
              <ProtectedRoute>
                <Locations />
              </ProtectedRoute>
            }
          />

          <Route path="/verify-email" element={<VerifyEmailPage />} />

          <Route
            path="/resend-verification"
            element={<ResendVerificationPage />}
          />

          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />

          {/* Replenishment: Managers and Inventory Staff only. */}
          <Route
            path="/reorder"
            element={
              <ProtectedRoute allowedRoles={["Manager", "Inventory Staff"]}>
                <Reorder />
              </ProtectedRoute>
            }
          />

          <Route
            path="/settings/categories"
            element={
              <ProtectedRoute allowedRoles={["Manager"]}>
                <CategoriesAdmin />
              </ProtectedRoute>
            }
          />

          <Route
            path="/settings"
            element={
              <ProtectedRoute>
                <Settings />
              </ProtectedRoute>
            }
          />

          {/* Incoming Transfers: Managers and Inventory Staff only. */}
          <Route
            path="/incoming-transfers"
            element={
              <ProtectedRoute allowedRoles={["Manager", "Inventory Staff"]}>
                <IncomingTransfers />
              </ProtectedRoute>
            }
          />

          <Route
            path="/purchase-orders"
            element={
              <ProtectedRoute>
                <PurchaseOrders />
              </ProtectedRoute>
            }
          />

          <Route
            path="/purchase-orders/:id"
            element={
              <ProtectedRoute>
                <PurchaseOrderDetail />
              </ProtectedRoute>
            }
          />

          <Route
           path="/settings/import"
           element={
              <ProtectedRoute allowedRoles={["Manager"]}>
                <ImportData />
              </ProtectedRoute>
            }
          />

          <Route path="*" element={<NotFound />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}

export default App;