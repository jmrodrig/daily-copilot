// Daily Copilot - VaultBridge.exe (C# 5). JSON request on stdin, JSON response on stdout.
//   1. Inventor's own Vault sign-in (via the Daily Copilot Inventor add-in), unless skip_inventor is true.
//   2. Standalone VDF login from COPILOT_VAULT_* environment variables.
//   3. Otherwise {"ok":false,"not_connected":true,"reason":"..."}.
using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;
using Autodesk.DataManagement.Client.Framework.Vault.Currency.Connections;
using Autodesk.DataManagement.Client.Framework.Vault.Results;
using VaultLibrary = Autodesk.DataManagement.Client.Framework.Vault.Library;

namespace DailyCopilot.VaultBridge
{
    public static class Program
    {
        public const string AddinGuid = "{D4C11E70-8F3B-4A2E-9E61-7C9B42F0A210}";

        [STAThread]
        public static int Main(string[] args)
        {
            // The resolver MUST be registered before any method touching VDF types is entered.
            AssemblyResolver.Register();
            Console.OutputEncoding = new UTF8Encoding(false);
            string json;
            try
            {
                Stream stdin = Console.OpenStandardInput();
                using (StreamReader reader = new StreamReader(stdin, new UTF8Encoding(false)))
                    json = reader.ReadToEnd();
            }
            catch (Exception ex)
            {
                Console.Out.Write(VaultJson.Fail("Could not read request: " + ex.Message));
                return 1;
            }
            string output = Run(json);
            Console.Out.Write(output);
            Console.Out.Flush();
            return 0;
        }

        private static string Run(string json)
        {
            Dictionary<string, object> req;
            try
            {
                req = VaultJson.ParseRequest(json);
            }
            catch (Exception ex)
            {
                return VaultJson.Fail("Invalid request JSON: " + ex.Message);
            }
            object skip;
            bool skipInventor = req.TryGetValue("skip_inventor", out skip) && skip is bool && (bool)skip;
            string inventorReason = "Inventor is not running";
            if (!skipInventor)
            {
                string viaInventor = TryInventor(json, out inventorReason);
                if (viaInventor != null) return viaInventor;
            }
            return RunStandalone(json, inventorReason);
        }

        // Returns the add-in's JSON response when Inventor is running and signed in to Vault, else null.
        private static string TryInventor(string json, out string reason)
        {
            reason = "Inventor is not running";
            object app;
            try
            {
                app = Marshal.GetActiveObject("Inventor.Application");
            }
            catch (Exception)
            {
                return null;
            }
            try
            {
                object addIns = app.GetType().InvokeMember("ApplicationAddIns", BindingFlags.GetProperty, null, app, null);
                object addIn = addIns.GetType().InvokeMember("ItemById", BindingFlags.InvokeMethod, null, addIns, new object[] { AddinGuid });
                object automation = addIn.GetType().InvokeMember("Automation", BindingFlags.GetProperty, null, addIn, null);
                if (automation == null)
                {
                    reason = "Daily Copilot Inventor add-in is not loaded (restart Inventor once after installing it)";
                    return null;
                }
                string response = (string)automation.GetType().InvokeMember("ExecuteVaultJson", BindingFlags.InvokeMethod, null, automation, new object[] { json });
                Dictionary<string, object> parsed = VaultJson.ParseRequest(response);
                object nc;
                if (parsed.TryGetValue("not_connected", out nc) && nc is bool && (bool)nc)
                {
                    object r;
                    reason = parsed.TryGetValue("reason", out r) ? Convert.ToString(r) : "Inventor is not signed in to Vault";
                    return null;
                }
                return response;
            }
            catch (Exception ex)
            {
                reason = "Daily Copilot Inventor add-in is not available (" + ex.Message + ")";
                return null;
            }
        }

        private static string RunStandalone(string json, string inventorReason)
        {
            string server = Environment.GetEnvironmentVariable("COPILOT_VAULT_SERVER");
            string vault = Environment.GetEnvironmentVariable("COPILOT_VAULT_NAME");
            string auth = Environment.GetEnvironmentVariable("COPILOT_VAULT_AUTH");
            string user = Environment.GetEnvironmentVariable("COPILOT_VAULT_USER");
            string password = Environment.GetEnvironmentVariable("COPILOT_VAULT_PASSWORD");
            bool windows = string.Equals(auth, "windows", StringComparison.OrdinalIgnoreCase);
            if (string.IsNullOrEmpty(server) || string.IsNullOrEmpty(vault) || (!windows && string.IsNullOrEmpty(user)))
                return VaultJson.NotConnected(inventorReason + "; and COPILOT_VAULT_SERVER / COPILOT_VAULT_NAME / COPILOT_VAULT_USER are not set");
            try
            {
                return RunWithLogin(json, server, vault, user, password, windows);
            }
            catch (Exception ex)
            {
                string msg = ex.Message ?? "";
                if (!string.IsNullOrEmpty(password)) msg = msg.Replace(password, "***");
                return VaultJson.NotConnected(inventorReason + "; standalone Vault login failed: " + msg);
            }
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static string RunWithLogin(string json, string server, string vault, string user, string password, bool windows)
        {
            AuthenticationFlags flags = windows ? AuthenticationFlags.WindowsAuthentication : AuthenticationFlags.Standard;
            LogInResult login = VaultLibrary.ConnectionManager.LogIn(server, vault, user ?? "", password ?? "", flags, null);
            if (login == null || !login.Success || login.Connection == null)
            {
                string why = login != null && login.Exception != null ? login.Exception.Message : "login refused";
                throw new InvalidOperationException(why);
            }
            Connection conn = login.Connection;
            try
            {
                return VaultCore.Execute(conn, "standalone_vdf", json);
            }
            finally
            {
                try { VaultLibrary.ConnectionManager.LogOut(conn); } catch (Exception) { }
            }
        }
    }
}
