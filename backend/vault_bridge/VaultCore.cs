// Daily Copilot - Vault bridge core (C# 5 compatible: no $"", ?., nameof, auto-property initialisers).
// Operates on an already logged-in VDF Connection. Shared by VaultBridge.exe (standalone login) and
// CopilotInventorAddin.dll (Inventor's own Vault sign-in).
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Web.Script.Serialization;
using Autodesk.Connectivity.WebServices;
using Autodesk.DataManagement.Client.Framework.Currency;
using Autodesk.DataManagement.Client.Framework.Vault.Currency.Connections;
using Autodesk.DataManagement.Client.Framework.Vault.Currency.Entities;
using Autodesk.DataManagement.Client.Framework.Vault.Settings;
using Autodesk.DataManagement.Client.Framework.Vault.Results;
using VaultFolder = Autodesk.DataManagement.Client.Framework.Vault.Currency.Entities.Folder;
using VDFFile = Autodesk.Connectivity.WebServices.File;
using Folder = Autodesk.Connectivity.WebServices.Folder;

namespace DailyCopilot.VaultBridge
{
    public static class AssemblyResolver
    {
        [ThreadStatic]
        private static HashSet<string> resolving;
        private static bool registered;

        // MUST be called before any method that references VDF / WebServices types is entered
        // (those methods are [MethodImpl(NoInlining)] so the JIT does not load the assemblies early).
        public static void Register()
        {
            if (registered) return;
            registered = true;
            AppDomain.CurrentDomain.AssemblyResolve += OnResolve;
        }

        public static string ClientDir()
        {
            string v = Environment.GetEnvironmentVariable("COPILOT_VAULT_CLIENT_DIR");
            return string.IsNullOrEmpty(v) ? @"C:\Program Files\Autodesk\Vault Client 2025\Explorer" : v;
        }

        public static string InventorBinDir()
        {
            string v = Environment.GetEnvironmentVariable("COPILOT_INVENTOR_BIN_DIR");
            return string.IsNullOrEmpty(v) ? @"C:\Program Files\Autodesk\Inventor 2025\Bin" : v;
        }

        private static Assembly OnResolve(object sender, ResolveEventArgs args)
        {
            string simple = args.Name.Split(',')[0].Trim();
            // Satellite resource lookups would recurse forever (StackOverflowException): never resolve them.
            if (simple.EndsWith(".resources", StringComparison.OrdinalIgnoreCase)) return null;
            if (resolving == null) resolving = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            if (resolving.Contains(simple)) return null;
            resolving.Add(simple);
            try
            {
                string[] dirs = new string[] { ClientDir(), InventorBinDir() };
                foreach (string dir in dirs)
                {
                    string candidate = Path.Combine(dir, simple + ".dll");
                    if (System.IO.File.Exists(candidate)) return Assembly.LoadFrom(candidate);
                }
                return null;
            }
            finally
            {
                resolving.Remove(simple);
            }
        }
    }

    public static class VaultJson
    {
        public static string Serialize(object value)
        {
            JavaScriptSerializer s = new JavaScriptSerializer();
            s.MaxJsonLength = int.MaxValue;
            return s.Serialize(value);
        }

        public static Dictionary<string, object> ParseRequest(string json)
        {
            JavaScriptSerializer s = new JavaScriptSerializer();
            s.MaxJsonLength = int.MaxValue;
            return s.Deserialize<Dictionary<string, object>>(json);
        }

        public static string Fail(string reason)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["ok"] = false;
            d["error"] = reason;
            return Serialize(d);
        }

        public static string NotConnected(string reason)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["ok"] = false;
            d["not_connected"] = true;
            d["reason"] = reason;
            return Serialize(d);
        }
    }

    public static class VaultCore
    {
        private const int DefaultLimit = 50;
        private const int MaxLimit = 200;

        [MethodImpl(MethodImplOptions.NoInlining)]
        public static string Execute(Connection conn, string authSource, string requestJson)
        {
            Dictionary<string, object> req;
            try
            {
                req = VaultJson.ParseRequest(requestJson);
            }
            catch (Exception ex)
            {
                return VaultJson.Fail("Invalid request JSON: " + ex.Message);
            }
            string op = Str(req, "op");
            try
            {
                Dictionary<string, object> result;
                switch (op)
                {
                    case "status": result = Status(conn, authSource); break;
                    case "search": result = Search(conn, req); break;
                    case "list_folder": result = ListFolder(conn, req); break;
                    case "file_details": result = FileDetails(conn, req); break;
                    case "acquire_readonly": result = AcquireReadonly(conn, req); break;
                    case "checkout": result = Checkout(conn, req); break;
                    case "undo_checkout": result = UndoCheckout(conn, req); break;
                    case "checkin": result = Checkin(conn, req); break;
                    default: return VaultJson.Fail("Unknown operation: " + op);
                }
                if (!result.ContainsKey("ok")) result["ok"] = true;
                result["auth_source"] = authSource;
                return VaultJson.Serialize(result);
            }
            catch (Exception ex)
            {
                return VaultJson.Fail(ex.GetType().Name + ": " + ex.Message);
            }
        }

        // ---- request helpers ------------------------------------------------------------------

        private static string Str(Dictionary<string, object> req, string key)
        {
            object v;
            return req.TryGetValue(key, out v) && v != null ? Convert.ToString(v) : null;
        }

        private static bool Bool(Dictionary<string, object> req, string key, bool dflt)
        {
            object v;
            if (req.TryGetValue(key, out v) && v is bool) return (bool)v;
            return dflt;
        }

        private static int Int(Dictionary<string, object> req, string key, int dflt)
        {
            object v;
            if (req.TryGetValue(key, out v) && v != null)
            {
                try { return Convert.ToInt32(v); } catch (Exception) { }
            }
            return dflt;
        }

        private static List<string> StrList(Dictionary<string, object> req, string key)
        {
            List<string> list = new List<string>();
            object v;
            if (req.TryGetValue(key, out v) && v is System.Collections.IEnumerable && !(v is string))
            {
                foreach (object o in (System.Collections.IEnumerable)v)
                    if (o != null) list.Add(Convert.ToString(o));
            }
            return list;
        }

        // ---- path helpers ---------------------------------------------------------------------

        private static string WorkingFolder(Connection conn)
        {
            return conn.WorkingFoldersManager.GetWorkingFolder("$").FullPath;
        }

        private static string NormVaultPath(string p)
        {
            if (string.IsNullOrEmpty(p)) return "$";
            p = p.Replace('\\', '/').Trim();
            if (p.Length > 1 && p.EndsWith("/")) p = p.Substring(0, p.Length - 1);
            if (!p.StartsWith("$")) p = "$/" + p.TrimStart('/');
            return p;
        }

        private static string VaultToLocal(Connection conn, string vaultPath)
        {
            string rel = NormVaultPath(vaultPath).Substring(1).TrimStart('/');
            return Path.Combine(WorkingFolder(conn), rel.Replace('/', '\\'));
        }

        private static string FullVaultPath(Folder folder, string fileName)
        {
            string f = folder == null ? "$" : folder.FullName;
            return f.TrimEnd('/') + "/" + fileName;
        }

        private static Folder FindFolder(Connection conn, string vaultFolder)
        {
            Folder[] found = conn.WebServiceManager.DocumentService.FindFoldersByPaths(new string[] { NormVaultPath(vaultFolder) });
            if (found == null || found.Length == 0 || found[0] == null || found[0].Id < 0)
                throw new InvalidOperationException("Vault folder not found: " + vaultFolder);
            return found[0];
        }

        private static VDFFile FindLatestFile(Connection conn, string vaultPath)
        {
            VDFFile[] found = conn.WebServiceManager.DocumentService.FindLatestFilesByPaths(new string[] { NormVaultPath(vaultPath) });
            if (found == null || found.Length == 0 || found[0] == null || found[0].Id < 0) return null;
            return found[0];
        }

        private static Dictionary<long, Folder> folderCache = new Dictionary<long, Folder>();

        private static Folder FolderOf(Connection conn, VDFFile f)
        {
            Folder cached;
            if (folderCache.TryGetValue(f.FolderId, out cached)) return cached;
            Folder folder = conn.WebServiceManager.DocumentService.GetFolderById(f.FolderId);
            folderCache[f.FolderId] = folder;
            return folder;
        }

        private static Dictionary<string, object> FileInfo(Connection conn, VDFFile f)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            Folder folder = FolderOf(conn, f);
            d["id"] = f.Id;
            d["master_id"] = f.MasterId;
            d["name"] = f.Name;
            d["vault_path"] = FullVaultPath(folder, f.Name);
            d["version"] = f.VerNum;
            d["state"] = f.FileLfCyc == null ? null : f.FileLfCyc.LfCycStateName;
            d["checked_out"] = f.CheckedOut;
            d["checked_out_to_me"] = f.CheckedOut && f.CkOutUserId == conn.UserID;
            d["checked_out_by"] = f.CheckedOut ? f.CkOutMach : null;
            d["size"] = f.FileSize;
            d["modified"] = f.ModDate.ToString("o");
            d["comment"] = f.Comm;
            d["local_path"] = VaultToLocal(conn, d["vault_path"] as string);
            return d;
        }

        // ---- operations -----------------------------------------------------------------------

        private static Dictionary<string, object> Status(Connection conn, string authSource)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["connected"] = true;
            d["server"] = conn.Server;
            d["vault_name"] = conn.Vault;
            d["user_name"] = conn.UserName;
            d["local_root"] = WorkingFolder(conn);
            return d;
        }

        private static Dictionary<string, object> Search(Connection conn, Dictionary<string, object> req)
        {
            string query = Str(req, "query") ?? "";
            string vaultFolder = Str(req, "vault_folder");
            List<string> exts = StrList(req, "extensions");
            int limit = Math.Max(1, Math.Min(MaxLimit, Int(req, "limit", DefaultLimit)));
            DocumentService docs = conn.WebServiceManager.DocumentService;

            PropDef[] defs = conn.WebServiceManager.PropertyService.GetPropertyDefinitionsByEntityClassId("FILE");
            PropDef nameDef = defs.FirstOrDefault(p => p.SysName == "ClientFileName");
            if (nameDef == null) throw new InvalidOperationException("File name property definition not found");

            List<SrchCond> conds = new List<SrchCond>();
            if (query.Length > 0)
            {
                SrchCond c = new SrchCond();
                c.PropDefId = nameDef.Id;
                c.PropTyp = PropertySearchType.SingleProperty;
                c.SrchOper = 1; // contains
                c.SrchRule = SearchRuleType.Must;
                c.SrchTxt = query;
                conds.Add(c);
            }
            long[] folderIds = null;
            if (!string.IsNullOrEmpty(vaultFolder) && NormVaultPath(vaultFolder) != "$")
                folderIds = new long[] { FindFolder(conn, vaultFolder).Id };

            List<Dictionary<string, object>> items = new List<Dictionary<string, object>>();
            string bookmark = string.Empty;
            SrchStatus status = null;
            bool truncated = false;
            while (items.Count < limit)
            {
                VDFFile[] page = docs.FindFilesBySearchConditions(conds.ToArray(), null, folderIds, true, true, ref bookmark, out status);
                if (page == null) break;
                foreach (VDFFile f in page)
                {
                    if (exts.Count > 0 && !exts.Any(e => f.Name.EndsWith(e, StringComparison.OrdinalIgnoreCase))) continue;
                    if (items.Count >= limit) { truncated = true; break; }
                    items.Add(FileInfo(conn, f));
                }
                if (truncated || status == null || items.Count >= limit || page.Length == 0 || (long)page.Length >= status.TotalHits) break;
                if (string.IsNullOrEmpty(bookmark)) break;
            }
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["files"] = items;
            d["count"] = items.Count;
            d["truncated"] = truncated || (status != null && status.TotalHits > items.Count && items.Count >= limit);
            return d;
        }

        private static Dictionary<string, object> ListFolder(Connection conn, Dictionary<string, object> req)
        {
            string vaultFolder = NormVaultPath(Str(req, "vault_folder"));
            DocumentService docs = conn.WebServiceManager.DocumentService;
            Folder folder = FindFolder(conn, vaultFolder);
            List<Dictionary<string, object>> folders = new List<Dictionary<string, object>>();
            Folder[] subs = docs.GetFoldersByParentId(folder.Id, false);
            if (subs != null)
                foreach (Folder s in subs)
                {
                    Dictionary<string, object> fd = new Dictionary<string, object>();
                    fd["name"] = s.Name;
                    fd["vault_path"] = s.FullName;
                    folders.Add(fd);
                }
            List<Dictionary<string, object>> files = new List<Dictionary<string, object>>();
            VDFFile[] fs = docs.GetLatestFilesByFolderId(folder.Id, false);
            if (fs != null)
                foreach (VDFFile f in fs) files.Add(FileInfo(conn, f));
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["vault_folder"] = folder.FullName;
            d["folders"] = folders;
            d["files"] = files;
            return d;
        }

        private static List<Dictionary<string, object>> Associations(Connection conn, VDFFile f, bool children)
        {
            DocumentService docs = conn.WebServiceManager.DocumentService;
            FileAssocArray[] arr = children
                ? docs.GetFileAssociationsByIds(new long[] { f.Id }, FileAssociationTypeEnum.None, false, FileAssociationTypeEnum.Dependency, false, false, false)
                : docs.GetFileAssociationsByIds(new long[] { f.Id }, FileAssociationTypeEnum.Dependency, false, FileAssociationTypeEnum.None, false, false, false);
            List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
            if (arr == null || arr.Length == 0 || arr[0] == null || arr[0].FileAssocs == null) return list;
            foreach (FileAssoc a in arr[0].FileAssocs)
            {
                VDFFile other = children ? a.CldFile : a.ParFile;
                if (other == null) continue;
                Dictionary<string, object> d = new Dictionary<string, object>();
                d["id"] = other.Id;
                d["master_id"] = other.MasterId;
                d["name"] = other.Name;
                d["expected_vault_path"] = a.ExpectedVaultPath;
                d["ref_id"] = a.RefId;
                list.Add(d);
            }
            return list;
        }

        private static Dictionary<string, object> FileDetails(Connection conn, Dictionary<string, object> req)
        {
            string vaultPath = Str(req, "vault_path");
            if (string.IsNullOrEmpty(vaultPath)) throw new InvalidOperationException("vault_path is required");
            VDFFile f = FindLatestFile(conn, vaultPath);
            if (f == null) throw new InvalidOperationException("File not found in Vault: " + vaultPath);
            Dictionary<string, object> d = FileInfo(conn, f);
            d["uses"] = Associations(conn, f, true);
            d["where_used"] = Associations(conn, f, false);
            List<Dictionary<string, object>> versions = new List<Dictionary<string, object>>();
            VDFFile[] all = conn.WebServiceManager.DocumentService.GetFilesByMasterId(f.MasterId);
            if (all != null)
                foreach (VDFFile v in all.OrderByDescending(x => x.VerNum).Take(10))
                {
                    Dictionary<string, object> vd = new Dictionary<string, object>();
                    vd["version"] = v.VerNum;
                    vd["comment"] = v.Comm;
                    vd["modified"] = v.ModDate.ToString("o");
                    vd["created_by"] = v.CreateUserName;
                    versions.Add(vd);
                }
            d["history"] = versions;
            return d;
        }

        private static Dictionary<string, object> AcquireReadonly(Connection conn, Dictionary<string, object> req)
        {
            string vaultPath = Str(req, "vault_path");
            string targetDir = Str(req, "target_dir");
            if (string.IsNullOrEmpty(vaultPath)) throw new InvalidOperationException("vault_path is required");
            VDFFile f = FindLatestFile(conn, vaultPath);
            if (f == null) throw new InvalidOperationException("File not found in Vault: " + vaultPath);

            string localPath = VaultToLocal(conn, vaultPath);
            Dictionary<string, object> d = new Dictionary<string, object>();
            if (System.IO.File.Exists(localPath) && string.IsNullOrEmpty(targetDir))
            {
                d["local_path"] = localPath;
                d["downloaded"] = false;
                return d;
            }
            AcquireFilesSettings settings = new AcquireFilesSettings(conn, false);
            if (!string.IsNullOrEmpty(targetDir))
            {
                Directory.CreateDirectory(targetDir);
                settings.LocalPath = new FolderPathAbsolute(targetDir);
            }
            // Download only: this bridge never passes AcquisitionOption.Checkout from here.
            settings.DefaultAcquisitionOption = AcquireFilesSettings.AcquisitionOption.Download;
            settings.AddFileToAcquire(new FileIteration(conn, f), AcquireFilesSettings.AcquisitionOption.Download);
            AcquireFilesResults results = conn.FileManager.AcquireFiles(settings);
            string dest = string.IsNullOrEmpty(targetDir) ? localPath : Path.Combine(targetDir, f.Name);
            foreach (FileAcquisitionResult r in results.FileResults)
            {
                if (r.LocalPath != null && r.LocalPath.FullPath != null) dest = r.LocalPath.FullPath;
                if (r.Exception != null) throw new InvalidOperationException("Download failed: " + r.Exception.Message);
            }
            d["local_path"] = dest;
            d["downloaded"] = true;
            return d;
        }

        private static Dictionary<string, object> Checkout(Connection conn, Dictionary<string, object> req)
        {
            string vaultPath = Str(req, "vault_path");
            VDFFile f = FindLatestFile(conn, vaultPath);
            if (f == null) throw new InvalidOperationException("File not found in Vault: " + vaultPath);
            Dictionary<string, object> d = new Dictionary<string, object>();
            if (f.CheckedOut)
            {
                if (f.CkOutUserId == conn.UserID)
                {
                    d["already_checked_out"] = true;
                    d["local_path"] = VaultToLocal(conn, vaultPath);
                    return d;
                }
                d["ok"] = false;
                d["error"] = "Checked out to another user (" + f.CkOutMach + ")";
                return d;
            }
            AcquireFilesSettings settings = new AcquireFilesSettings(conn, false);
            settings.DefaultAcquisitionOption = AcquireFilesSettings.AcquisitionOption.Checkout;
            settings.AddFileToAcquire(new FileIteration(conn, f), AcquireFilesSettings.AcquisitionOption.Checkout);
            AcquireFilesResults results = conn.FileManager.AcquireFiles(settings);
            string dest = VaultToLocal(conn, vaultPath);
            foreach (FileAcquisitionResult r in results.FileResults)
            {
                if (r.LocalPath != null && r.LocalPath.FullPath != null) dest = r.LocalPath.FullPath;
                if (r.Exception != null) throw new InvalidOperationException("Check-out failed: " + r.Exception.Message);
            }
            d["checked_out"] = true;
            d["local_path"] = dest;
            return d;
        }

        private static Dictionary<string, object> UndoCheckout(Connection conn, Dictionary<string, object> req)
        {
            string vaultPath = Str(req, "vault_path");
            VDFFile f = FindLatestFile(conn, vaultPath);
            if (f == null) throw new InvalidOperationException("File not found in Vault: " + vaultPath);
            Dictionary<string, object> d = new Dictionary<string, object>();
            if (!f.CheckedOut || f.CkOutUserId != conn.UserID)
            {
                d["ok"] = false;
                d["error"] = "Not checked out to the current user: nothing to undo";
                return d;
            }
            conn.FileManager.UndoCheckoutFile(new FileIteration(conn, f), new FilePathAbsolute(VaultToLocal(conn, vaultPath)));
            d["undone"] = true;
            return d;
        }

        private static Dictionary<string, object> Checkin(Connection conn, Dictionary<string, object> req)
        {
            string localPath = Str(req, "local_path");
            string vaultFolderPath = Str(req, "vault_folder");
            string vaultPath = Str(req, "vault_path");
            string comment = Str(req, "comment") ?? "";
            bool keepCheckedOut = Bool(req, "keep_checked_out", false);
            List<string> childPaths = StrList(req, "child_vault_paths");
            if (string.IsNullOrEmpty(localPath) || !System.IO.File.Exists(localPath))
                throw new InvalidOperationException("Local file not found: " + localPath);
            if (string.IsNullOrEmpty(vaultPath))
            {
                string rel = localPath.Substring(WorkingFolder(conn).TrimEnd('\\').Length).Replace('\\', '/');
                vaultPath = NormVaultPath(rel);
            }
            if (string.IsNullOrEmpty(vaultFolderPath))
            {
                int slash = vaultPath.LastIndexOf('/');
                vaultFolderPath = slash > 0 ? vaultPath.Substring(0, slash) : "$";
            }

            // Every CAD child must already be in Vault: abort rather than check in a broken reference.
            List<VDFFile> children = new List<VDFFile>();
            List<string> missing = new List<string>();
            foreach (string cp in childPaths)
            {
                VDFFile c = FindLatestFile(conn, cp);
                if (c == null) missing.Add(cp); else children.Add(c);
            }
            if (missing.Count > 0)
                throw new InvalidOperationException("Cannot check in: these referenced files are not in Vault yet: " + string.Join(", ", missing.ToArray()));

            Folder folder = FindFolder(conn, vaultFolderPath);
            VDFFile existing = FindLatestFile(conn, vaultPath);
            Dictionary<string, object> d = new Dictionary<string, object>();
            FilePathAbsolute abs = new FilePathAbsolute(localPath);
            VDFFile result;
            if (existing == null)
            {
                FileAssocParam[] assocs = BuildAssociations(conn, null, children);
                FileIteration added = conn.FileManager.AddFile(new VaultFolder(conn, folder), comment, assocs, null, FileClassification.None, false, abs);
                result = added.EntityIterationId > 0 ? FindLatestFile(conn, vaultPath) : null;
                d["added_new"] = true;
            }
            else
            {
                if (!existing.CheckedOut || existing.CkOutUserId != conn.UserID)
                    throw new InvalidOperationException("The file is not checked out to the current user");
                FileAssocParam[] assocs = BuildAssociations(conn, existing, children);
                FileIteration it = new FileIteration(conn, existing);
                FileIteration done = conn.FileManager.CheckinFile(it, comment, keepCheckedOut, assocs, null, true,
                    Path.GetFileName(localPath), FileClassification.None, false, abs);
                result = FindLatestFile(conn, vaultPath);
            }
            d["vault_path"] = vaultPath;
            d["version"] = result == null ? (object)null : (object)result.VerNum;
            return d;
        }

        // Existing associations whose child is not being replaced are preserved; the given children are added.
        private static FileAssocParam[] BuildAssociations(Connection conn, VDFFile existing, List<VDFFile> children)
        {
            List<FileAssocParam> list = new List<FileAssocParam>();
            HashSet<long> masters = new HashSet<long>();
            foreach (VDFFile c in children)
            {
                FileAssocParam p = new FileAssocParam();
                p.CldFileId = c.Id;
                p.Typ = AssociationType.Dependency;
                p.Source = string.Empty;
                p.RefId = string.Empty;
                p.ExpectedVaultPath = string.Empty;
                list.Add(p);
                masters.Add(c.MasterId);
            }
            if (existing != null)
            {
                FileAssocArray[] arr = conn.WebServiceManager.DocumentService.GetFileAssociationsByIds(
                    new long[] { existing.Id }, FileAssociationTypeEnum.None, false, FileAssociationTypeEnum.Dependency, false, false, false);
                if (arr != null && arr.Length > 0 && arr[0] != null && arr[0].FileAssocs != null)
                {
                    foreach (FileAssoc a in arr[0].FileAssocs)
                    {
                        if (a.CldFile == null || masters.Contains(a.CldFile.MasterId)) continue;
                        FileAssocParam p = new FileAssocParam();
                        p.CldFileId = a.CldFile.Id;
                        p.Typ = a.Typ;
                        p.Source = a.Source;
                        p.RefId = a.RefId;
                        p.ExpectedVaultPath = a.ExpectedVaultPath;
                        list.Add(p);
                    }
                }
            }
            return list.ToArray();
        }
    }
}
