// Daily Copilot - Inventor 2025 add-in (C# 5). No ribbon buttons: it only exposes Vault operations on
// Inventor's own Vault sign-in through ApplicationAddIn.Automation.ExecuteVaultJson(json).
using System;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using Autodesk.DataManagement.Client.Framework.Vault.Currency.Connections;
using Inventor;

namespace DailyCopilot.VaultBridge
{
    [ComVisible(true)]
    [Guid("D4C11E70-8F3B-4A2E-9E61-7C9B42F0A210")]
    [ClassInterface(ClassInterfaceType.None)]
    public class CopilotInventorAddin : ApplicationAddInServer
    {
        private BridgeAutomation automation;

        public void Activate(ApplicationAddInSite addInSiteObject, bool firstTime)
        {
            // Register BEFORE entering any method that references VDF / WebServices types.
            AssemblyResolver.Register();
            automation = new BridgeAutomation();
        }

        public void Deactivate()
        {
            automation = null;
            GC.Collect();
            GC.WaitForPendingFinalizers();
        }

        public void ExecuteCommand(int commandID)
        {
        }

        public object Automation
        {
            get { return automation; }
        }
    }

    [ComVisible(true)]
    [Guid("5B0E1C2A-7A3D-4E0B-8C1F-3A6D9E4B7F11")]
    [ClassInterface(ClassInterfaceType.AutoDual)]
    public class BridgeAutomation
    {
        public string ExecuteVaultJson(string requestJson)
        {
            AssemblyResolver.Register();
            try
            {
                return Dispatch(requestJson);
            }
            catch (Exception ex)
            {
                return VaultJson.NotConnected("Inventor Vault add-in error: " + ex.Message);
            }
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static string Dispatch(string requestJson)
        {
            Connection conn = FindConnection();
            if (conn == null)
                return VaultJson.NotConnected("Inventor Vault add-in is not signed in");
            return VaultCore.Execute(conn, "inventor_addin", requestJson);
        }

        // Connectivity.InventorAddin.EdmAddin -> EdmSecurity.Instance.VaultConnection (when IsConnected).
        [MethodImpl(MethodImplOptions.NoInlining)]
        private static Connection FindConnection()
        {
            foreach (Assembly a in AppDomain.CurrentDomain.GetAssemblies())
            {
                Type t = null;
                try { t = a.GetType("Connectivity.InventorAddin.EdmAddin.EdmSecurity", false); }
                catch (Exception) { }
                if (t == null) continue;
                object instance = GetStatic(t, "Instance");
                if (instance == null) continue;
                PropertyInfo connected = t.GetProperty("IsConnected", BindingFlags.Public | BindingFlags.Instance);
                if (connected != null && !(bool)connected.GetValue(instance, null)) return null;
                PropertyInfo vc = t.GetProperty("VaultConnection", BindingFlags.Public | BindingFlags.Instance);
                if (vc == null) continue;
                return vc.GetValue(instance, null) as Connection;
            }
            return null;
        }

        private static object GetStatic(Type t, string name)
        {
            PropertyInfo p = t.GetProperty(name, BindingFlags.Public | BindingFlags.Static);
            if (p != null) return p.GetValue(null, null);
            FieldInfo f = t.GetField(name, BindingFlags.Public | BindingFlags.Static);
            return f == null ? null : f.GetValue(null);
        }
    }
}
