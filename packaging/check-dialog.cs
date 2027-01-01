// Exercise only the chooser in the compiled installer. A private desktop
// keeps the modal dialogs off the user's screen. Never call Setup.Main.
using System;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Globalization;
using System.Windows.Forms;
using System.Linq;
class InstallerDialogCheck {
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, uint flags, uint access, IntPtr security);
    [DllImport("user32.dll")] static extern bool SetThreadDesktop(IntPtr desktop);
    [DllImport("user32.dll")] static extern IntPtr GetActiveWindow();
    [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr parent, int id);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr wnd, uint msg, IntPtr w, IntPtr l);
    static MethodInfo choose;
    static Version payload;
    static void Exercise(bool ko, string expected, string label, Version oldVersion, bool busy) {
        string issue=null; int confirm=0;
        var values=new object[]{@"C:\Users\Example\Programs\Madang", @"C:\Users\Example\Madang\Host",oldVersion,payload,busy,true,false};
        using (var timer=new System.Windows.Forms.Timer{Interval=80}) {
            timer.Tick+= delegate {
                if(Application.OpenForms.Count==0)return;
                var form=Application.OpenForms[0];
                if(confirm!=0){
                    var wnd=GetActiveWindow();
                    if(wnd!=IntPtr.Zero && wnd!=form.Handle && GetDlgItem(wnd,6)!=IntPtr.Zero) {
                        int id=confirm==1 ? 7 : 6;
                        confirm++;
                        PostMessage(wnd,273,(IntPtr)id,IntPtr.Zero);
                    }
                    return;
                }
                try{
                    var panel=(TableLayoutPanel)form.Controls[0];
                    var boxes=panel.Controls.OfType<CheckBox>().ToArray();
                    var buttons=panel.Controls.OfType<FlowLayoutPanel>().Single().Controls.OfType<Button>().ToList();
                    if(busy && buttons.Count!=2) throw new Exception("wrong busy actions");
                    if(boxes.Length != (busy?0:2)) throw new Exception("wrong startup choices");
                    foreach(var box in boxes)box.Checked=!box.Checked;
                    if(expected=="remove") {
                        var remove=buttons.Single(b=>b.Text==label);
                        confirm=1;
                        remove.PerformClick();
                        if(confirm!=2 || !form.Visible)throw new Exception("decline did not return to menu");
                        remove.PerformClick();
                        if(confirm!=3)throw new Exception("missing removal confirmation");
                    }
                    else buttons.Single(b=>b.Text==label).PerformClick();
                }catch(Exception e){issue=e.ToString();form.Close();}
            };
            timer.Start();
            var result=(string)choose.Invoke(null,values);
            timer.Stop();
            if(issue!=null)throw new Exception(issue);
            if(result!=expected)throw new Exception("action "+expected+" returned "+result);
            bool primary= expected=="install" || expected=="update" || expected=="repair";
            if((bool)values[5]==primary || (bool)values[6]!=primary)throw new Exception("checkbox result");
            Console.WriteLine("PASS "+(ko?"ko ":"en ")+(expected??"cancel"));
        }
    }
    [STAThread] static void Main(string[] args){
        var desk=CreateDesktop("MadangDialogTest"+Guid.NewGuid().ToString("N"),IntPtr.Zero,IntPtr.Zero,0,0x1ff,IntPtr.Zero);
        if(desk==IntPtr.Zero)throw new Exception("Create "+Marshal.GetLastWin32Error());
        var t=new Thread(new ThreadStart(delegate{
            if(!SetThreadDesktop(desk))throw new Exception("Set failed");
            Run(args);
        }));
        t.SetApartmentState(ApartmentState.STA);
        t.Start();t.Join();
    }
    static void Run(string[] args){
        var setup=Assembly.LoadFile(args[0]);
        var version=setup.GetName().Version;
        payload=new Version(version.Major,version.Minor,version.Build);
        choose=setup.GetType("Setup").GetMethod("ChooseAction",BindingFlags.NonPublic|BindingFlags.Static);
        Application.EnableVisualStyles();
        foreach(bool ko in new[]{false,true}){
            Thread.CurrentThread.CurrentUICulture=CultureInfo.GetCultureInfo(ko?"ko-KR":"en-US");
            var same=payload;
            Exercise(ko,"install",ko?"설치":"Install",null,false);
            Exercise(ko,"update",ko?"업데이트":"Update",new Version(0,0,0),false);
            Exercise(ko,"repair",ko?"복구":"Repair",same,false);
            Exercise(ko,null,ko?"취소":"Cancel",same,false);
            Exercise(ko,"retry",ko?"다시 확인":"Check again",same,true);
            Exercise(ko,"remove",ko?"제거…":"Remove…",same,false);
        }
    }
}
